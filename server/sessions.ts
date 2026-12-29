import type { Attempt, Goal, Job, Observation } from "./model.ts";

// Use the latest measured occupancy for this session. Token billing fields
// can be cumulative and cannot stand in for context usage.
export function contextFull(g: Goal, agent: string): boolean {
  // A rewind retains the agent ID. Measurements from before the reset
  // must not trigger another reset when the new turn has no sample.
  const start = g.turns.findLastIndex((t) => t.agent === agent && t.rotated);
  const usage = g.turns.findLast((turn, index) => {
    const sample = turn.receipt?.lastUsage;
    return (
      index >= start &&
      turn.agent === agent &&
      turn.phase === "ended" &&
      sample?.contextWindowUsedTokens !== undefined &&
      (sample.contextWindowMaxTokens ?? 0) > 0
    );
  })?.receipt?.lastUsage;
  return (
    !!usage?.contextWindowMaxTokens &&
    (usage.contextWindowUsedTokens ?? 0) / usage.contextWindowMaxTokens >= 0.7
  );
}

// A question continuation stays in its current attempt. A fallback to a
// fresh session retains the assignment and answer but no previous thread.
export function answerWorker(
  g: Goal,
  attempt: Attempt,
  view: Observation,
): string | undefined {
  const task = g.tasks.find((t) => t.id === attempt.taskId);
  const agent = view.agents[attempt.agent];
  if (
    view.unknown ||
    !agent ||
    agent.busy ||
    agent.failed ||
    agent.stopped ||
    task?.owner !== attempt.agent ||
    task.attempts.at(-1) !== attempt.id ||
    attempt.revision !== g.revision ||
    task.revision !== g.revision ||
    attempt.status === "failed" ||
    attempt.status === "cancelled"
  )
    return;
  const latest = g.turns.findLast((t) => t.agent === attempt.agent);
  if (
    latest?.role !== "worker" ||
    latest.phase !== "ended" ||
    latest.failed ||
    latest.id !== attempt.turnIds.at(-1) ||
    latest.host !== g.target.host ||
    contextFull(g, attempt.agent)
  )
    return;
  return attempt.agent;
}

// A retry is a new attempt. Start over after two unsuccessful reports in
// one session, even when both turns returned syntactically valid JSON.
export function selectWorker(
  g: Goal,
  taskId: string,
  job: Job,
  view: Observation,
): string | undefined {
  if (job.fresh) return;
  const task = g.tasks.find((t) => t.id === taskId);
  if (!task) return;
  const last = g.attempts.find((a) => a.id === task.attempts.at(-1));
  if (!last || last.status !== "reported" || last.scope !== job.scope) return;
  if (last.outcome && last.outcome !== "completed") {
    const previous = g.attempts.find((a) => a.id === task.attempts.at(-2));
    if (
      previous?.agent === last.agent &&
      previous.outcome &&
      previous.outcome !== "completed"
    )
      return;
  }
  return answerWorker(g, last, view);
}
