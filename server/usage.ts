import type { Attempt, Event, Goal, Review } from "./model.ts";

// Capture transitions in the same durable write as the outbox. Polls and
// retries of the same message must not create new usage records.
export function recordUsage(before: Goal, g: Goal, event: Event, now: number) {
  // Turns are append-only and retain their position across restarts.
  for (const [i, turn] of g.turns.entries()) {
    const previous = before.turns[i]?.phase;
    if (previous === turn.phase) continue;
    if (!previous) {
      turn.queuedAt = now;
      if (turn.message) turn.promptBytes = Buffer.byteLength(turn.message);
    }
    if (turn.phase === "sent") turn.sentAt = now;
    if (turn.phase === "ended" || turn.phase === "void") turn.closedAt = now;
  }
  if (
    before.status !== g.status ||
    before.reason !== g.reason ||
    before.revision !== g.revision ||
    before.turns.length !== g.turns.length ||
    before.evidenceRevision !== g.evidenceRevision
  ) {
    (g.history ??= []).push({
      at: now,
      event: event.type,
      status: g.status,
      reason: g.reason,
      revision: g.revision,
      turns: g.turns.length,
      evidence: g.evidence.length,
    });
  }
}

export function turnCounts(g: Goal) {
  const counts = {
    total: g.turns.length,
    coordinator: 0,
    worker: 0,
    verifier: 0,
  };
  for (const turn of g.turns) counts[turn.role]++;
  return counts;
}

function countBy(keys: string[]) {
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return Object.fromEntries(counts);
}

function bytes(values: (number | undefined)[]) {
  let total = 0;
  let samples = 0;
  for (const value of values)
    if (value !== undefined) {
      total += value;
      samples++;
    }
  return { total, samples };
}

function coordinatorUsage(g: Goal) {
  const turns = g.turns.filter((t) => t.role === "coordinator");
  let peakContextTokens: number | undefined;
  let peakContextFraction: number | undefined;
  for (const turn of turns) {
    const usage = turn.receipt?.lastUsage;
    const used = usage?.contextWindowUsedTokens;
    const max = usage?.contextWindowMaxTokens;
    if (used === undefined) continue;
    peakContextTokens = Math.max(peakContextTokens ?? 0, used);
    if (max && max > 0)
      peakContextFraction = Math.max(peakContextFraction ?? 0, used / max);
  }
  return {
    promptBytes: bytes(turns.map((t) => t.promptBytes)),
    responseBytes: bytes(turns.map((t) => t.receipt?.responseBytes)),
    peakContextTokens,
    peakContextFraction,
    rotations: turns.filter((t) => t.rotated).length,
    wakeReasons: countBy(turns.map((t) => t.wakeReason ?? "unknown")),
  };
}

function workerUsage(g: Goal) {
  const turns = g.turns.filter((t) => t.role === "worker");
  const firstAttempts = new Set(g.tasks.map((t) => t.attempts[0]));
  const retries = turns.filter(
    (t) => t.id === t.attemptId && !firstAttempts.has(t.id),
  );
  const continuations = turns.filter((t) => t.id !== t.attemptId);
  return {
    tasks: g.tasks.length,
    attempts: g.attempts.length,
    sessions: new Set(turns.map((t) => t.agent)).size,
    retries: retries.length,
    reusedRetries: retries.filter((t) => !t.first).length,
    continuations: continuations.length,
    reusedContinuations: continuations.filter((t) => !t.first).length,
  };
}

function automaticRepairs(
  g: Goal,
  attempts: Map<string, Attempt>,
  reviews: Map<string, Review>,
) {
  const repairs = new Set(g.reviews.flatMap((r) => r.automaticAttemptId ?? []));
  let reviewed = 0;
  let passed = 0;
  let pending: Attempt | undefined;
  // Only a fresh valid verdict immediately following a completed repair
  // measures that repair. Never attribute a later manual fix to automation.
  for (const t of g.turns) {
    if (t.role !== "verifier") {
      pending =
        t.attemptId && repairs.has(t.attemptId)
          ? attempts.get(t.attemptId)
          : undefined;
      continue;
    }
    const review = reviews.get(t.id);
    if (!review?.verdict || review.invalid) continue;
    if (
      pending?.outcome === "completed" &&
      pending.revision === review.snapshot.revision
    ) {
      reviewed++;
      if (review.verdict.verdict === "PASS") passed++;
    }
    pending = undefined;
  }
  return { scheduled: repairs.size, reviewed, passed };
}

export function usageReport(g: Goal) {
  const attempts = new Map(g.attempts.map((a) => [a.id, a]));
  const reviews = new Map(g.reviews.map((r) => [r.turnId ?? r.id, r]));
  const done = g.history?.find((item) => item.status === "DONE");
  return {
    goalId: g.id,
    target: g.target,
    createdAt: g.createdAt,
    status: g.status,
    reason: g.reason,
    scheduled: turnCounts(g),
    agents: new Set(g.turns.map((t) => t.agent)).size,
    summary: {
      coordinator: coordinatorUsage(g),
      workers: workerUsage(g),
      questions: {
        total: g.questions.length,
        byTask: countBy(g.questions.map((q) => q.taskId)),
        answered: g.questions.filter((q) => q.answer).length,
      },
      lookups: g.lookups,
      automaticRepairs: automaticRepairs(g, attempts, reviews),
      rework: g.reviews.filter(
        (r) => !r.invalid && r.verdict?.verdict === "REWORK",
      ).length,
      verifiedMs:
        done && g.createdAt !== undefined ? done.at - g.createdAt : undefined,
    },
    history: g.history ?? [],
    turns: g.turns.map((t) => {
      const attempt = attempts.get(t.attemptId ?? t.id);
      const review = reviews.get(t.id);
      return {
        id: t.id,
        agent: t.agent,
        role: t.role,
        rotated: t.rotated,
        wakeReason: t.wakeReason,
        selection: g.agents?.[t.role] ?? { provider: g.config[t.role] },
        host: t.host,
        workspaceId: t.workspaceId,
        revision: t.revision,
        phase: t.phase,
        queuedAt: t.queuedAt,
        sentAt: t.sentAt,
        closedAt: t.closedAt,
        promptBytes: t.promptBytes,
        failed: t.failed,
        receipt: t.receipt,
        task: attempt?.task,
        taskId: attempt?.taskId,
        attemptId: attempt?.id,
        automaticAttemptId: review?.automaticAttemptId,
        outcome: attempt?.outcome,
        result: attempt?.status,
        verdict: review?.verdict?.verdict,
        invalid: review?.invalid,
      };
    }),
  };
}
