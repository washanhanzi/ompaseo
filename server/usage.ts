import type { Event, Goal } from "./model.ts";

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

export function usageReport(g: Goal) {
  const attempts = new Map(g.attempts.map((a) => [a.id, a]));
  const reviews = new Map(g.reviews.map((r) => [r.id, r]));
  return {
    goalId: g.id,
    target: g.target,
    createdAt: g.createdAt,
    status: g.status,
    reason: g.reason,
    scheduled: turnCounts(g),
    agents: new Set(g.turns.map((t) => t.agent)).size,
    history: g.history ?? [],
    turns: g.turns.map((t) => {
      const attempt = attempts.get(t.attemptId ?? t.id);
      const review = reviews.get(t.id);
      return {
        id: t.id,
        agent: t.agent,
        role: t.role,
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
        outcome: attempt?.outcome,
        result: attempt?.status,
        verdict: review?.verdict?.verdict,
        invalid: review?.invalid,
      };
    }),
  };
}
