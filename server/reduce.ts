import {
  designAdvice,
  inspect,
  ask,
  readUpdates,
  reportOutcome,
  updatePrefix,
} from "../shared/messages.ts";
import {
  findingSummary,
  recordFindings,
  reopenSuperseded,
  unresolved,
} from "./findings.ts";
import {
  documentError,
  documents,
  phaseFile,
  updateDocuments,
} from "./documents.ts";
import { currentPhase, validatePhases } from "./phases.ts";
import { expandAssignments } from "./assignments.ts";
import { coordinatorInstruction, wakeReason } from "./updates.ts";
import { selectWorker, answerWorker, contextFull } from "./sessions.ts";
import { scopedCorrection, reviewOwners } from "./review.ts";
import {
  dependentTasks,
  occupied,
  validateJobs,
  eligibleJobs,
  blockedJobs,
} from "./scheduler.ts";
import { recordLookup } from "./lookup.ts";
import {
  askQuestion,
  answerQuestion,
  openQuestions,
  questionUpdate,
} from "./questions.ts";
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
  type Job,
  type Question,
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
  const { revision, criteriaRevision, evidenceRevision } = g;
  const phase = currentPhase(g);
  const criteria = phase?.criteria ?? g.criteria;
  const evidence = currentEvidence(g).filter((e) =>
    criteria.includes(e.criterion),
  );
  const key = digest([
    evidence.map((e) => e.id),
    "attempt-scoped-evidence-v3",
    ...(phase ? [phase.name, criteria] : []),
    revision,
    criteriaRevision,
    evidenceRevision,
    tree,
    tasks,
  ]);
  return {
    phase: phase?.name,
    key,
    revision,
    criteriaRevision,
    evidenceRevision,
    criteria,
    evidence,
    tree,
  };
}

function index(g: Goal, additions: Evidence[], turn: Turn, attempt?: Attempt) {
  if (!additions.length) return;
  const goalRevision = turn.revision ?? 1;
  const key = (e: Evidence) =>
    JSON.stringify([e.criterion, e.path, e.revision, e.check, e.regression]);
  const entries = new Map(
    g.evidence
      .filter(
        (e) => e.goalRevision === goalRevision && !!e.taskId === !!attempt,
      )
      .map((e) => [key(e), e]),
  );
  const before = g.evidence.length;
  for (const item of additions) {
    const identity = key(item);
    let entry = entries.get(identity);
    if (entry && item.regression) {
      const finding = unresolved(g).find(
        (f) => f.id === item.regression!.findingId,
      );
      if (finding && Number(entry.id.slice(1)) <= finding.evidenceFloor)
        entry = undefined;
    }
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

function queue(
  g: Goal,
  role: Turn["role"],
  instruction: string,
  existingAgent?: string,
  reason?: string,
): Turn {
  const hex = digest([g.id, g.turns.length]).slice(0, 32);
  const id = hex.replace(
    /(.{8})(.{4}).(.{3}).(.{3})(.{12})/,
    "$1-$2-4$3-8$4-$5",
  );
  // Only rotate where the scheduler has already established an idle turn
  // boundary. A retry of a queued message keeps its original session.
  const rotate =
    role === "coordinator" &&
    g.coordinator &&
    (g.rotateCoordinator || contextFull(g, g.coordinator));
  const session =
    role === "coordinator"
      ? rotate
        ? undefined
        : g.coordinator
      : existingAgent;
  const turn: Turn = {
    id,
    role,
    agent: session ?? id,
    first: !session,
    rotated: rotate || undefined,
    wakeReason:
      role === "coordinator" ? (reason ?? "stalled_rework") : undefined,
    phase: "queued",
    host: agentTarget(g, role).host,
    instruction,
    revision: g.revision,
  };
  if (role === "coordinator") {
    g.coordinator = turn.agent;
    delete g.rotateCoordinator;
  }
  if (role === "verifier" && !session) g.activeReview = id;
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
    const turn = g.turns.find((t) => t.id === (review.turnId ?? review.id))!;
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

function finishReview(
  g: Goal,
  output: unknown,
  now: number,
  view: Observation,
) {
  const review = g.reviews.find((r) => r.id === g.activeReview)!;
  if (review.design) {
    const advice = designAdvice.safeParse(output).data;
    if (advice) {
      review.advice = advice;
      g.designPending = false;
      g.activeReview = undefined;
      g.errors = 0;
      g.status = "RUNNING";
      g.pending.push(
        "Independent design review. Replan from this analysis and address the open findings. " +
          JSON.stringify(advice),
      );
      return;
    }
  }
  const parsed = verdict.safeParse(review.design ? undefined : output);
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
  if (
    !result ||
    (result.verdict === "PASS" && !covered(result)) ||
    !recordFindings(g, review, result)
  ) {
    review.invalid =
      "Missing or malformed verdict, or unverified criteria or finding resolutions";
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
      if (review.snapshot.phase) {
        g.phaseIndex = (g.phaseIndex ?? 0) + 1;
        // Also rotate if integration later returns to planning for repairs.
        g.rotateCoordinator = true;
        reopenSuperseded(g);
        g.allowScopedRework = g.reviewWhenComplete = false;
        g.status = "RUNNING";
        g.stalls = 0;
        const next = currentPhase(g);
        if (next)
          g.pending.push(
            "Checkpoint passed. Continue with " +
              phaseFile(g.phaseIndex) +
              " (" +
              next.name +
              ").",
          );
        else g.ready = true;
        return;
      }
      g.status = "DONE";
      g.reason = "Verified every criterion";
      for (const task of g.tasks)
        if (task.revision === g.revision && task.status === "completed")
          task.status = "verified";
      break;
    case "REWORK":
      g.status = "RUNNING";
      g.reason = "Independent review requested changes";
      g.correction = review.snapshot;
      if (g.designPending) {
        g.allowScopedRework = g.reviewWhenComplete = false;
        g.ready = true;
        return;
      }
      // A plan authorizes at most one automatic correction. Another failed
      // review requires a new decision even if the worker changed its proof.
      const job = g.allowScopedRework && scopedCorrection(g, result);
      g.allowScopedRework = false;
      if (job) {
        const retry = dispatchJob(g, job, view);
        if (retry) {
          review.automaticAttemptId = retry.id;
          g.reviewWhenComplete = true;
          return;
        }
      }
      g.reviewWhenComplete = false;
      g.pending.push(updatePrefix.rework + JSON.stringify(result.findings));
  }
}

function collect(g: Goal, t: Turn, view: Observation, now: number) {
  const attempt = g.attempts.find((a) => a.id === t.attemptId);
  const agent = view.agents[t.id];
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
    const question = ask.safeParse(output).data;
    if (question && t.revision === g.revision) askQuestion(g, t, question);
    if (g.questions.some((q) => q.turnId === t.id && !q.invalid)) {
      // A turn that asked for guidance cannot settle the task. The complete
      // report arrives after the worker has incorporated the answer.
      g.tasks.find((task) => task.id === attempt.taskId)!.status = "waiting";
      return;
    }
    const data = report.safeParse(output).data;
    t.changes = data?.changes;
    attempt.checkResults = data?.checks;
    attempt.concerns = data?.concerns;
    attempt.outcome = data ? reportOutcome(data) : "failed";
    const status = data ? "reported" : "failed";
    setStatus(g, attempt, status);
    attempt.result = data?.summary ?? "Worker stopped without a valid report";
    const checkpoint = currentPhase(g);
    index(
      g,
      (data?.evidence ?? []).filter(
        (e) =>
          !checkpoint ||
          t.revision !== g.revision ||
          checkpoint.criteria.includes(e.criterion),
      ),
      t,
      attempt,
    );
    const claimed = new Set(data?.evidence.map((e) => e.criterion));
    const compact =
      attempt.outcome === "completed" &&
      !attempt.concerns?.length &&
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
    if (!data) {
      if (output && typeof output === "object" && "documents" in output)
        g.pending.push(
          "Plan rejected. Check the plan and documents. Use uppercase Markdown filenames and nonempty markdown up to 32000 characters per update.",
        );
      else if (output && typeof output === "object" && "jobs" in output)
        g.pending.push(
          "Plan rejected. Check the job fields, T IDs, dependency references and batch size.",
        );
      return; // A quiet or failed planning turn still gets an independent review.
    }
    t.changes = data.changes;
    if (data.inspect) {
      const mixed =
        data.resetContext ||
        data.documents ||
        data.replacePending ||
        data.answers?.length ||
        data.jobs.length ||
        data.evidence.length ||
        data.ready ||
        data.wake ||
        data.phases ||
        data.criteria ||
        data.decision ||
        data.skillInstructions;
      g.pending.push(
        mixed
          ? "Plan rejected. Send inspect alone, then submit a plan after receiving the result."
          : recordLookup(g, data.inspect),
      );
      return;
    }
    const open = unresolved(g);
    if (
      data.criteria &&
      g.findings.some(
        (f) =>
          f.revision === g.revision &&
          g.criteria.includes(f.latest.criterion) &&
          !data.criteria!.includes(f.latest.criterion),
      )
    ) {
      g.pending.push(
        "Plan rejected. Preserve criteria with review findings. Submit regression evidence to dispute a finding.",
      );
      return;
    }
    if (
      data.jobs.some((job) =>
        job.findingIds?.some((id) => !open.some((f) => f.id === id)),
      )
    ) {
      g.pending.push("Plan rejected. Use only open finding IDs.");
      return;
    }
    const expanded = expandAssignments(g, data);
    if ("error" in expanded) {
      g.pending.push(expanded.error);
      return;
    }
    const planError =
      validatePhases(g, data, expanded.jobs) ?? documentError(g, data);
    if (planError) {
      g.pending.push("Plan rejected. " + planError);
      return;
    }
    const pending = data.replacePending ? [] : g.backlog;
    if (
      data.criteria &&
      pending.some((job) =>
        job.criteria?.some((c) => !data.criteria!.includes(c)),
      )
    ) {
      g.pending.push(
        "Pending jobs reference removed criteria. Replan with replacePending:true.",
      );
      return;
    }
    const batch = validateJobs({ ...g, backlog: pending }, expanded.jobs);
    if ("error" in batch) {
      g.pending.push("Plan rejected. " + batch.error);
      return;
    }
    try {
      if (data.answers?.length) {
        const batch = { ...g, questions: g.questions.map((q) => ({ ...q })) };
        for (const reply of data.answers) answerQuestion(batch, t, reply);
        g.questions = batch.questions;
      }
    } catch (error) {
      g.pending.push("Correct the answer: " + String(error));
      return;
    }
    if (data.phases && !g.phases) {
      g.phases = data.phases;
      g.phaseIndex = 0;
    }
    if (data.documents) updateDocuments(g, data.documents);
    g.skillInstructions = expanded.skills;
    if (data.criteria && digest(data.criteria) !== digest(g.criteria)) {
      g.criteria = [...new Set(data.criteria)];
      indexCriteria(g);
      g.criteriaRevision++;
    }
    if (data.decision) {
      g.decisions.push(data.decision);
      if (data.pinDecision)
        (g.pinnedDecisions ??= []).push("D" + g.decisions.length);
    }
    index(g, data.evidence, t);
    if (data.wake)
      g.wake = { reason: data.wake.reason, at: now + data.wake.seconds * 1000 };
    if (
      data.jobs.length ||
      data.ready ||
      data.reviewWhenComplete !== undefined ||
      data.allowScopedRework !== undefined
    ) {
      g.reviewWhenComplete = data.reviewWhenComplete ?? false;
      g.allowScopedRework = data.allowScopedRework ?? false;
    }
    if (data.resetContext) g.rotateCoordinator = true;
    if (
      (data.resetContext || (data.documents && !data.evidence.length)) &&
      !data.jobs.length &&
      !data.answers?.length &&
      !data.ready &&
      !g.wake &&
      !pending.length &&
      !g.tasks.some(occupied)
    )
      g.pending.push("Continue current work from PLAN.md.");
    g.ready = data.ready;
    g.backlog = [...pending, ...batch.jobs];
  }
}

function dispatchJob(g: Goal, job: Job, view: Observation) {
  const task = g.tasks.find((t) =>
    job.taskId ? t.id === job.taskId : t.task === job.task,
  );
  if (
    task &&
    ["queued", "running", "unknown", "waiting"].includes(task.status)
  ) {
    g.pending.push("Already in progress: " + task.id);
    return;
  }
  const taskId = task?.id ?? job.taskId ?? nextTaskId(g);
  if (task && view.agents[task.owner]?.busy) {
    g.pending.push("Worker still busy: " + task.id);
    return;
  }
  if (task)
    for (const downstream of dependentTasks(g, taskId))
      downstream.status = "stale";
  const session = selectWorker(g, taskId, job, view);
  const dependencies = job.dependsOn?.map((id) => {
    const prior = g.attempts.findLast((a) => a.taskId === id)!;
    return {
      taskId: id,
      summary: prior.result?.slice(0, 800),
      evidence: prior.evidenceIds,
    };
  });
  if (job.findingIds?.length)
    job.correction = unresolved(g)
      .filter((f) => job.findingIds!.includes(f.id))
      .map((f) => f.latest);
  const next = queue(
    g,
    "worker",
    JSON.stringify({ ...job, taskId, dependencies }),
    session,
  );
  next.attemptId = next.id;
  const attempt: Attempt = {
    ...job,
    id: next.id,
    taskId,
    revision: next.revision,
    phaseIndex: g.phaseIndex,
    turnIds: [next.id],
    evidenceIds: [],
    agent: next.agent,
    status: "queued",
  };
  for (const f of unresolved(g))
    if (job.findingIds?.includes(f.id)) f.attempts.push(attempt.id);
  g.attempts.push(attempt);
  registerAttempt(g, attempt);
  reopenSuperseded(g);
  return attempt;
}

function deliverAnswers(g: Goal, view: Observation) {
  const pending = g.questions.filter(
    (q) => !q.invalid && q.revision === g.revision && !q.deliveryTurnId,
  );
  for (const attemptId of new Set(pending.map((q) => q.attemptId))) {
    const questions = pending.filter((q) => q.attemptId === attemptId);
    if (questions.some((q) => !q.answer)) continue;
    const attempt = g.attempts.find((a) => a.id === attemptId)!;
    const task = g.tasks.find((t) => t.id === attempt.taskId)!;
    if (task.status !== "waiting" || view.agents[attempt.agent]?.busy) continue;
    const original = g.turns.find((t) => t.id === attempt.id)!;
    const assignment = JSON.parse(original.instruction);
    const answers = g.questions
      .filter((q) => q.attemptId === attempt.id && q.answer && !q.invalid)
      .map((q) => ({
        questionId: q.id,
        question: q.question,
        answer: q.answer,
      }));
    const turn = queue(
      g,
      "worker",
      JSON.stringify({ ...assignment, answers }),
      answerWorker(g, attempt, view),
    );
    turn.attemptId = attempt.id;
    attempt.turnIds.push(turn.id);
    task.owner = attempt.agent = turn.agent;
    setStatus(g, attempt, "queued");
    for (const q of questions) q.deliveryTurnId = turn.id;
  }
}

function cancelQuestions(g: Goal, reason: string) {
  for (const q of g.questions) {
    if (q.invalid || q.deliveryTurnId) continue;
    q.invalid = reason;
    g.pending = g.pending.filter((item) => item !== questionUpdate(q));
    const attempt = g.attempts.find((a) => a.id === q.attemptId);
    if (
      attempt &&
      !g.turns.some(
        (t) =>
          t.attemptId === attempt.id &&
          (t.phase === "queued" || t.phase === "sent"),
      )
    )
      setStatus(g, attempt, "cancelled");
  }
}

function reconcile(g: Goal, view: Observation, now: number): Effect[] {
  g.active = [...view.active];
  if (view.unknown) {
    for (const a of g.attempts)
      if (a.status === "running" || a.status === "queued") {
        if (
          !g.tasks.some(
            (task) => task.id === a.taskId && task.status === "waiting",
          )
        )
          setStatus(g, a, "unknown");
      }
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
    if (a)
      for (const q of g.questions)
        if (q.turnId === stopped.id) {
          q.invalid = "Worker stopped";
          g.pending = g.pending.filter((item) => item !== questionUpdate(q));
        }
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
    g.status = "RUNNING";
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
      // An amendment can race with rewind before the new prompt is sent.
      // The empty conversation still needs full startup instructions.
      if (t.rotated && !t.first) g.rotateCoordinator = true;
      // An unsent update may also contain earlier amendments or worker results.
      if (t.role === "coordinator" && !t.first && !t.rotated)
        g.pending.unshift(
          ...readUpdates(t.instruction).filter(
            (item) =>
              !g.questions.some((q) => q.invalid && item === questionUpdate(q)),
          ),
        );
      continue;
    }
    if (
      t.role === "worker" &&
      t.phase === "queued" &&
      !t.first &&
      !record?.delivered &&
      !view.agents[t.agent]
    ) {
      // The continuation never reached its session, and observation confirmed
      // that session is gone. The queued assignment is self-contained.
      const attempt = g.attempts.find((a) => a.id === t.attemptId)!;
      t.agent = t.id;
      t.first = true;
      attempt.agent = t.agent;
      g.tasks.find((task) => task.id === attempt.taskId)!.owner = t.agent;
      t.message = prompt(g, t);
    }
    collect(g, t, view, now);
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
    g.pending.push("Read PLAN.md and STATUS.md to resume current work.");
  }
  if (g.wake && g.wake.at <= now) {
    g.pending.push("Recheck " + g.wake.reason);
    g.wake = undefined;
  }

  deliverAnswers(g, view);
  if (g.backlog.length) {
    const failed = blockedJobs(g);
    if (failed.length) {
      g.backlog = g.backlog.filter((job) => !failed.includes(job));
      g.pending.push(
        updatePrefix.dependencies +
          JSON.stringify(
            failed.map(({ taskId, dependsOn }) => ({ taskId, dependsOn })),
          ),
      );
      g.reviewWhenComplete = false;
    }
    for (const job of eligibleJobs(g, view)) {
      g.backlog = g.backlog.filter((item) => item.taskId !== job.taskId);
      dispatchJob(g, job, view);
    }
  }
  const current = g.reviews.find((r) => r.id === g.activeReview);
  if (current) {
    if (typeof view.tree === "function")
      return [{ type: "readTree", read: view.tree }];
    const frozen = snapshot(g, view.tree);
    const turn = g.turns.find((t) => t.id === (current.turnId ?? current.id))!;
    if (
      current.snapshot.key !== frozen.key ||
      g.active.length ||
      g.pending.length
    ) {
      invalidate(g, "Work changed during review");
    } else if (
      !turn.first &&
      turn.phase === "queued" &&
      !view.agents[turn.agent]
    ) {
      invalidate(g, "Reviewer session lost during document lookup");
      g.ready = true;
    } else if (turn.phase === "ended") {
      const observed = view.agents[turn.id];
      const output = observed?.output;
      const request =
        !observed?.failed &&
        output &&
        typeof output === "object" &&
        "inspect" in output &&
        !("verdict" in output)
          ? inspect.safeParse(output.inspect).data
          : undefined;
      if (request?.tool === "get_document") {
        // Keep the same reviewer and frozen snapshot across paged reads.
        const next = queue(g, "verifier", recordLookup(g, request), turn.agent);
        current.turnId = next.id;
        g.status = "VERIFYING";
        return [{ type: "send", turn: next }];
      }
      finishReview(
        g,
        observed?.failed ? undefined : observed?.output,
        now,
        view,
      );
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
  if (!busy && !g.pending.length && !g.wake && openQuestions(g).length) {
    const outstanding = openQuestions(g);
    if (outstanding.some((q) => (q.reminders ?? 0) >= 2)) {
      pause(
        g,
        "Coordinator did not answer a worker question. Resume or amend the goal.",
      );
      return [];
    }
    for (const q of outstanding) {
      q.reminders = (q.reminders ?? 0) + 1;
      g.pending.push(questionUpdate(q));
    }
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
  if (
    g.reviewWhenComplete &&
    !busy &&
    !sent.length &&
    !g.backlog.length &&
    !g.wake &&
    g.pending.length &&
    g.pending.every(
      (item) =>
        typeof item !== "string" &&
        item.goalRevision === g.revision &&
        item.outcome === "completed" &&
        // Let the coordinator assess notes once the planned jobs finish.
        !item.concerns?.length,
    ) &&
    g.tasks.every(
      (task) => task.revision !== g.revision || task.status === "completed",
    )
  ) {
    g.pending = [];
    g.ready = true;
    g.reviewWhenComplete = false;
  }
  if (!busy && g.pending.length && !batching) {
    g.status = "RUNNING";
    g.reason = "Resuming coordinator";
    const reason = wakeReason(g);
    const instruction = coordinatorInstruction(g.pending.splice(0), g.revision);
    return [
      {
        type: "send",
        turn: queue(g, "coordinator", instruction, undefined, reason),
      },
    ];
  }
  if (
    busy ||
    sent.length ||
    g.backlog.length ||
    g.active.length ||
    g.wake ||
    g.questions.some((q) => !q.invalid && !q.deliveryTurnId)
  ) {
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
  if (typeof view.tree === "function")
    return [{ type: "readTree", read: view.tree }];
  const frozen = snapshot(g, view.tree);
  if (g.correction && !g.designPending) {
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
              updatePrefix.stalled + JSON.stringify(findings),
            ),
          },
        ];
      }
    } else g.stalls = 0;
  }
  const { criteria, ...identity } = frozen;
  const owners = g.allowScopedRework ? reviewOwners(g) : undefined;
  const findings = findingSummary(g, frozen.evidence);
  const turn = queue(
    g,
    "verifier",
    JSON.stringify({ ...identity, owners, findings }),
  );
  g.reviews.push({
    id: turn.id,
    snapshot: frozen,
    design: g.designPending || undefined,
  });
  g.status = "VERIFYING";
  g.reason = "Independent review";
  return [{ type: "send", turn }];
}

export function reduce(
  state: Goal,
  event: Event,
): { state: Goal; effects: Effect[]; question?: Question } {
  const g = normalizeGoal(structuredClone(state));
  let effects: Effect[] = [];
  if (g.status === "CANCELLED") {
    if (event.type === "stop")
      g.stops = g.stops.filter((s) => s.agent !== event.agent);
    if (event.type === "observe")
      effects = g.stops.map((s) => ({ type: "stop", ...s }));
  } else if (g.status !== "DONE")
    switch (event.type) {
      case "ask":
      case "reply": {
        const turn = g.turns.find((t) => t.id === event.turnId);
        if (
          !turn ||
          !["sent", "queued"].includes(turn.phase) ||
          g.status === "PAUSED" ||
          g.status === "BLOCKED"
        )
          throw Error("Inactive turn");
        const question =
          event.type === "ask"
            ? askQuestion(g, turn, event.input)
            : answerQuestion(g, turn, event.input);
        return { state: g, effects, question };
      }
      case "observe":
        if (g.status !== "PAUSED")
          effects = reconcile(g, event.view, event.now);
        break;
      case "workspace":
        if (event.repositories) g.repositories = event.repositories;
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
        g.backlog = [];
        cancelQuestions(g, "Cancelled");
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
          for (const q of openQuestions(g)) q.reminders = 0;
          g.correction = undefined;
          g.status = "RUNNING";
          g.pending.push(
            "User resumed the goal. Continue from saved progress.",
          );
        }
        break;
      case "amend":
        (g.archivedDocuments ??= {})[g.revision] = documents(g);
        delete g.notes;
        g.backlog = [];
        cancelQuestions(g, "Goal revised");
        invalidate(g, "Goal revised");
        g.allowScopedRework = g.reviewWhenComplete = false;
        g.designPending = false;
        g.phases = undefined;
        g.phaseIndex = undefined;
        g.revision++;
        g.amendments.push(event.text);
        g.pending.push("User " + event.type + ": " + event.text);
        g.correction = undefined;
        g.stalls = 0;
        g.wake = undefined;
        if (g.status !== "PAUSED") g.status = "RUNNING";
    }
  // A digest request is provisional. Replay the observation against the
  // original state once the adapter has supplied the checkout fingerprint.
  if (effects[0]?.type === "readTree") return { state, effects };
  return { state: g, effects };
}
