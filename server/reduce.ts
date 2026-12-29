import { readUpdates } from "../shared/messages.ts";
import { expandAssignments } from "./assignments.ts";
import { lookup } from "./lookup.ts";
import { prompt } from "./prompts.ts";
import { createHash } from "node:crypto";
import {
  agentTarget,
  currentEvidence,
  indexCriteria,
  nextTaskId,
  normalizeGoal,
  plan,
  registerAttempt,
  report,
  verdict,
  type Effect,
  type Attempt,
  type Event,
  type Goal,
  type Observation,
  type Snapshot,
  type Turn,
  type Evidence,
  type Verdict,
} from "./model.ts";

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function snapshot(g: Goal, tree: string): Snapshot {
  // Collapse retries of the same task. Attempt IDs, messages and verifier activity are not work.
  const tasks = g.tasks.map((t) => [t.id, t.status]);
  const { revision, criteriaRevision, evidenceRevision, criteria } = g;
  const key = digest([
    "revision-scoped-evidence-v2",
    revision,
    criteriaRevision,
    evidenceRevision,
    tree,
    tasks,
  ]);
  return {
    key,
    revision,
    criteriaRevision,
    evidenceRevision,
    criteria,
    evidence: currentEvidence(g),
    tree,
  };
}

function index(g: Goal, additions: Evidence[], turn: Turn, attempt?: Attempt) {
  if (!additions.length) return;
  const goalRevision = turn.revision ?? 1;
  const key = (e: Evidence) =>
    JSON.stringify([e.criterion, e.path, e.revision, e.check]);
  const entries = new Map(
    g.evidence
      .filter((e) => e.goalRevision === goalRevision)
      .map((e) => [key(e), e]),
  );
  const before = g.evidence.length;
  for (const item of additions) {
    const identity = key(item);
    let entry = entries.get(identity);
    if (!entry) {
      entry = {
        ...item,
        id: "E" + (g.evidence.length + 1),
        goalRevision,
        turnId: turn.id,
        taskId: attempt?.taskId,
        attemptId: attempt?.id,
      };
      g.evidence.push(entry);
      entries.set(identity, entry);
    }
    if (attempt && !attempt.evidenceIds.includes(entry.id))
      attempt.evidenceIds.push(entry.id);
  }
  if (g.evidence.length !== before && goalRevision === g.revision)
    g.evidenceRevision++;
}

function setStatus(g: Goal, attempt: Attempt, status: Attempt["status"]) {
  attempt.status = status;
  const task = g.tasks.find((t) => t.id === attempt.taskId)!;
  if (task.attempts.at(-1) === attempt.id)
    task.status = attempt.outcome ?? status;
}

function queue(g: Goal, role: Turn["role"], instruction: string): Turn {
  const hex = digest([g.id, g.turns.length]).slice(0, 32);
  const id = hex.replace(
    /(.{8})(.{4}).(.{3}).(.{3})(.{12})/,
    "$1-$2-4$3-8$4-$5",
  );
  const session = role === "coordinator" ? g.coordinator : undefined;
  const turn: Turn = {
    id,
    role,
    agent: session ?? id,
    first: !session,
    phase: "queued",
    host: agentTarget(g, role).host,
    instruction,
    revision: g.revision,
  };
  if (role === "coordinator") g.coordinator = turn.agent;
  if (role === "verifier") g.activeReview = id;
  turn.message = prompt(g, turn);
  g.turns.push(turn);
  g.quietSince = undefined;
  g.ready = false;
  return turn;
}

function invalidate(g: Goal, reason: string) {
  const review = g.reviews.find((r) => r.id === g.activeReview);
  if (review) {
    review.invalid = reason;
    const turn = g.turns.find((t) => t.id === review.id)!;
    if (turn.phase !== "ended") turn.phase = "void";
    g.activeReview = undefined;
  }
  g.quietSince = undefined;
}

function pause(g: Goal, reason: string) {
  invalidate(g, reason);
  g.status = "PAUSED";
  g.reason = reason;
}

function finishReview(g: Goal, output: unknown, now: number) {
  const review = g.reviews.find((r) => r.id === g.activeReview)!;
  const parsed = verdict.safeParse(output);
  const result = parsed.data;
  g.activeReview = undefined;
  const covered = (pass: Extract<Verdict, { verdict: "PASS" }>) =>
    review.snapshot.criteria.every(
      (c) =>
        pass.findings.some((f) => f.criterion === c) &&
        review.snapshot.evidence.some(
          (e) => e.criterion === c && (e.goalRevision ?? 1) === g.revision,
        ),
    );
  if (!result || (result.verdict === "PASS" && !covered(result))) {
    review.invalid =
      "Missing or malformed verdict, or PASS lacks indexed criterion evidence";
    g.status = "WAITING";
    g.reason = review.invalid;
    g.quietSince = now;
    if (++g.errors >= 3)
      pause(g, "Three invalid reviews. Check verifier output.");
    return;
  }
  review.verdict = result;
  g.errors = 0;
  switch (result.verdict) {
    case "PASS":
      g.status = "DONE";
      g.reason = "Verified every criterion";
      for (const task of g.tasks)
        if (task.revision === g.revision && task.status === "completed")
          task.status = "verified";
      break;
    case "NEEDS_USER":
      g.status = "BLOCKED";
      g.reason = [
        result.question,
        result.dependency,
        result.why_blocked,
        result.findings[0].next_action,
      ].join(" ");
      break;
    case "REWORK":
      g.status = "RUNNING";
      g.reason = "Independent review requested changes";
      g.correction = review.snapshot;
      g.pending.push(
        "Address these specific gaps, preserve valid work and rerun affected checks. " +
          JSON.stringify(result.findings),
      );
  }
}

function collect(
  g: Goal,
  t: Turn,
  agent: Observation["agents"][string] | undefined,
  now: number,
) {
  const attempt = g.attempts.find((a) => a.id === t.attemptId);
  if (agent?.delivered) {
    t.phase = "sent";
    t.workspaceId = agent.workspaceId;
  }
  if (t.phase !== "sent") return;
  if (attempt) setStatus(g, attempt, "running");
  if (agent?.busy) return;
  t.phase = "ended";
  t.receipt = agent?.receipt;
  t.failed = agent?.failed;
  g.quietSince = undefined;
  const output = agent?.failed ? undefined : agent?.output;
  if (attempt) {
    const data = report.safeParse(output).data;
    attempt.checkResults = data?.checks;
    attempt.concerns = data?.concerns;
    attempt.outcome = data ? data.outcome : "failed";
    if (
      (attempt.outcome === "completed" || !attempt.outcome) &&
      (data?.checks?.failed || data?.checks?.skipped || data?.concerns?.length)
    )
      attempt.outcome = "partial";
    const status = data ? "reported" : "failed";
    setStatus(g, attempt, status);
    attempt.result = data?.summary ?? "Worker stopped without a valid report";
    index(g, data?.evidence ?? [], t, attempt);
    const claimed = new Set(data?.evidence.map((e) => e.criterion));
    const compact =
      attempt.outcome === "completed" &&
      attempt.revision === g.revision &&
      attempt.result.length > 800;
    g.pending.push({
      task: attempt.task,
      status,
      taskId: attempt.taskId,
      attemptId: attempt.id,
      outcome: attempt.outcome,
      goalRevision: attempt.revision,
      summary: compact
        ? attempt.result.slice(0, 799).replace(/[\uD800-\uDBFF]$/, "") + "…"
        : attempt.result,
      evidenceIds: [...attempt.evidenceIds],
      criterionIds: g.criterionIndex
        .filter((c) => claimed.has(c.text))
        .map((c) => c.id),
      checks: attempt.checkResults,
      concerns: attempt.concerns,
    });
  } else if (t.role === "coordinator") {
    if (t.revision && t.revision !== g.revision) return;
    const data = plan.safeParse(output).data;
    if (!data) return; // A quiet or failed planning turn still gets an independent review.
    if (data.inspect) {
      const mixed =
        data.jobs.length ||
        data.evidence.length ||
        data.ready ||
        data.wake ||
        data.criteria ||
        data.decision ||
        data.skillInstructions;
      g.pending.push(
        mixed
          ? "Plan rejected. Send inspect alone, then submit a plan after receiving the result."
          : lookup(g, data.inspect),
      );
      return;
    }
    const expanded = expandAssignments(g, data);
    if ("error" in expanded) {
      g.pending.push(expanded.error);
      return;
    }
    g.skillInstructions = expanded.skills;
    if (data.criteria && digest(data.criteria) !== digest(g.criteria)) {
      g.criteria = [...new Set(data.criteria)];
      indexCriteria(g);
      g.criteriaRevision++;
    }
    if (data.decision) g.decisions.push(data.decision);
    index(g, data.evidence, t);
    if (data.wake)
      g.wake = { reason: data.wake.reason, at: now + data.wake.seconds * 1000 };
    g.ready = data.ready;
    for (const job of expanded.jobs) {
      const task = g.tasks.find((t) =>
        job.taskId ? t.id === job.taskId : t.task === job.task,
      );
      if (task && ["queued", "running", "unknown"].includes(task.status)) {
        g.pending.push("Already in progress: " + task.id);
        continue;
      }
      const taskId = task?.id ?? job.taskId ?? nextTaskId(g);
      const next = queue(g, "worker", JSON.stringify({ ...job, taskId }));
      next.attemptId = next.id;
      const attempt: Attempt = {
        ...job,
        id: next.id,
        taskId,
        revision: next.revision,
        turnIds: [next.id],
        evidenceIds: [],
        agent: next.agent,
        status: "queued",
      };
      g.attempts.push(attempt);
      registerAttempt(g, attempt);
    }
  }
}

function reconcile(g: Goal, view: Observation, now: number): Effect[] {
  g.active = [...view.active];
  if (view.unknown) {
    for (const a of g.attempts)
      if (!a.result && a.status !== "cancelled") setStatus(g, a, "unknown");
    g.quietSince = undefined;
    g.status = g.activeReview ? "VERIFYING" : "WAITING";
    g.reason = view.unknown;
    return [];
  }
  const open = g.turns.filter(
    (t) => t.phase === "queued" || t.phase === "sent",
  );
  const stopped = open.find((t) => view.agents[t.id]?.stopped);
  if (stopped) {
    stopped.phase = "void";
    const a = g.attempts.find((a) => a.id === stopped.attemptId);
    if (a) setStatus(g, a, "cancelled");
    pause(g, "Agent stopped by user");
    return [];
  }
  if (view.permission) {
    invalidate(g, "Permission required");
    g.status = "BLOCKED";
    g.permission = true;
    g.reason = view.permission;
    return [];
  }
  if (g.permission) {
    g.permission = false;
    g.pending.push("Permission request resolved. Check the result.");
  }
  if (view.stalled) {
    pause(g, view.stalled);
    return [];
  }
  for (const t of open) {
    const record = view.agents[t.id];
    if (
      t.phase === "queued" &&
      !record?.delivered &&
      t.revision &&
      t.revision !== g.revision
    ) {
      t.phase = "void";
      const job = g.attempts.find((a) => a.id === t.attemptId);
      if (job) setStatus(g, job, "cancelled");
      // An unsent update may also contain earlier amendments or worker results.
      if (t.role === "coordinator" && !t.first)
        g.pending.unshift(...readUpdates(t.instruction));
      continue;
    }
    collect(g, t, record, now);
    if (t.phase === "ended") delete t.message;
  }
  if (
    g.coordinator &&
    !view.agents[g.coordinator] &&
    !g.turns.some(
      (t) => t.agent === g.coordinator && t.phase === "queued" && t.first,
    )
  ) {
    for (const t of g.turns)
      if (t.agent === g.coordinator && t.phase === "queued") t.phase = "void";
    g.coordinator = undefined;
    g.pending.push(
      "Reconstruct the coordinator session from saved goal records.",
    );
  }
  if (g.wake && g.wake.at <= now) {
    g.pending.push("Recheck " + g.wake.reason);
    g.wake = undefined;
  }

  const frozen = snapshot(g, view.tree);
  const current = g.reviews.find((r) => r.id === g.activeReview);
  if (current) {
    const turn = g.turns.find((t) => t.id === current.id)!;
    if (
      current.snapshot.key !== frozen.key ||
      g.active.length ||
      g.pending.length
    ) {
      invalidate(g, "Work changed during review");
    } else if (turn.phase === "ended") {
      const observed = view.agents[turn.id];
      finishReview(g, observed?.failed ? undefined : observed?.output, now);
      if (g.status !== "RUNNING") return [];
    } else {
      g.status = "VERIFYING";
      return turn.phase === "queued" ? [{ type: "send", turn }] : [];
    }
  }
  const sent = g.turns.filter((t) => t.phase === "sent");
  const busy =
    sent.some((t) => t.role === "coordinator") ||
    (g.coordinator && view.agents[g.coordinator]?.busy);
  const queued = g.turns.filter((t) => t.phase === "queued");
  if (queued.length) {
    g.status = "RUNNING";
    g.reason = "Dispatching work";
    return queued
      .filter((t) => !view.agents[t.agent]?.busy)
      .map((turn) => ({ type: "send", turn }));
  }
  // Batch ordinary reports. Controls, failed workers and timed checks can
  // require a decision while other workers are still running.
  const batching =
    sent.some((t) => t.role === "worker") &&
    g.pending.every(
      (item) =>
        typeof item !== "string" &&
        item.status === "reported" &&
        (!item.outcome || item.outcome === "completed") &&
        (!item.goalRevision || item.goalRevision === g.revision),
    );
  if (!busy && g.pending.length && !batching) {
    g.status = "RUNNING";
    g.reason = "Resuming coordinator";
    const pending = g.pending.splice(0);
    const instruction =
      pending.length === 1 && typeof pending[0] === "string"
        ? pending[0]
        : JSON.stringify(pending);
    return [
      {
        type: "send",
        turn: queue(g, "coordinator", instruction),
      },
    ];
  }
  if (busy || sent.length || g.active.length || g.wake) {
    g.quietSince = undefined;
    g.status = busy ? "RUNNING" : "WAITING";
    g.reason = busy
      ? "Coordinator working"
      : (g.wake?.reason ?? "Waiting for work to settle");
    return [];
  }
  g.quietSince ??= now;
  g.status = "WAITING";
  g.reason = "Settling";
  if (!g.ready && now - g.quietSince < g.config.settleMs) return [];
  if (g.correction) {
    const last = g.correction;
    g.correction = undefined;
    if (
      last.evidenceRevision === frozen.evidenceRevision &&
      last.tree === frozen.tree
    ) {
      if (++g.stalls >= g.config.maxStalls) {
        pause(g, "Repeated rework without new evidence");
        return [];
      }
      if (last.key === frozen.key) {
        g.correction = last;
        const findings = g.reviews.findLast(
          (r) => r.snapshot.key === last.key && r.verdict,
        )?.verdict;
        g.status = "RUNNING";
        g.reason = "No new evidence";
        return [
          {
            type: "send",
            turn: queue(
              g,
              "coordinator",
              "Still missing evidence. " + JSON.stringify(findings),
            ),
          },
        ];
      }
    } else g.stalls = 0;
  }
  const { criteria, ...identity } = frozen;
  const turn = queue(g, "verifier", JSON.stringify(identity));
  g.reviews.push({ id: turn.id, snapshot: frozen });
  g.status = "VERIFYING";
  g.reason = "Independent review";
  return [{ type: "send", turn }];
}

export function reduce(
  state: Goal,
  event: Event,
): { state: Goal; effects: Effect[] } {
  const g = normalizeGoal(structuredClone(state));
  let effects: Effect[] = [];
  if (g.status === "CANCELLED") {
    if (event.type === "stop")
      g.stops = g.stops.filter((s) => s.agent !== event.agent);
    if (event.type === "observe")
      effects = g.stops.map((s) => ({ type: "stop", ...s }));
  } else if (g.status !== "DONE")
    switch (event.type) {
      case "observe":
        if (g.status !== "PAUSED" && (g.status !== "BLOCKED" || g.permission))
          effects = reconcile(g, event.view, event.now);
        break;
      case "workspace":
        g.target.workspaceId = event.id;
        g.target.cwd = event.cwd;
        break;
      case "ack": {
        const turn = g.turns.find((t) => t.id === event.id);
        if (turn?.phase === "queued") {
          turn.phase = "sent";
          turn.workspaceId = event.workspaceId;
        }
        break;
      }
      case "cancel":
        for (const t of g.turns)
          if (t.phase !== "ended") {
            if (!g.stops.some((s) => s.agent === t.agent))
              g.stops.push({ agent: t.agent, host: t.host });
            t.phase = "void";
          }
        for (const a of g.attempts) if (!a.result) setStatus(g, a, "cancelled");
        invalidate(g, "Cancelled");
        g.status = "CANCELLED";
        g.reason = "Cancelled by user";
        g.active = [];
        g.pending = [];
        g.wake = undefined;
        break;
      case "pause":
        pause(g, "Paused by user");
        break;
      case "resume":
        if (g.status === "PAUSED") {
          g.errors = g.stalls = 0;
          g.correction = undefined;
          g.status = "RUNNING";
          g.pending.push(
            "User resumed the goal. Continue from saved progress.",
          );
        }
        break;
      case "answer":
      case "amend":
        if (event.type === "answer" && g.status !== "BLOCKED") break;
        invalidate(g, "Goal revised");
        g.revision++;
        g.amendments.push(event.text);
        if (event.type === "answer") g.pending.push(g.reason);
        g.pending.push("User " + event.type + ": " + event.text);
        g.correction = undefined;
        g.stalls = 0;
        g.wake = undefined;
        if (g.status !== "PAUSED") g.status = "RUNNING";
    }
  return { state: g, effects };
}
