import type { Job, Plan } from "../shared/messages.ts";
import type { Goal } from "./model.ts";

export function currentPhase(g: Goal) {
  return g.phases?.[g.phaseIndex ?? 0];
}

export function validatePhases(g: Goal, plan: Plan, jobs: Job[]) {
  const criteria = plan.criteria ?? g.criteria;
  if (plan.phases) {
    if (g.phases && JSON.stringify(g.phases) !== JSON.stringify(plan.phases))
      return "Checkpoints are fixed for this revision.";
    if (
      !g.phases &&
      (g.backlog.length ||
        g.attempts.some((a) => a.revision === g.revision) ||
        g.reviews.some((r) => r.snapshot.revision === g.revision))
    )
      return "Declare phases before scheduling work or review.";
    const covered = new Set(plan.phases.flatMap((p) => p.criteria));
    if (
      new Set(plan.phases.map((p) => p.name)).size !== plan.phases.length ||
      covered.size !== new Set(criteria).size ||
      criteria.some((c) => !covered.has(c))
    )
      return "Use unique phase names and cover exactly the goal criteria.";
  }
  if (g.phases && g.criteria.some((c) => !criteria.includes(c)))
    return "Keep previously declared phase criteria for integration.";
  const phase = g.phases ? currentPhase(g) : plan.phases?.[0];
  if (!phase) return;
  if (g.phases && criteria.some((c) => !g.criteria.includes(c)))
    return "Keep the planned criteria until integration.";
  if (
    jobs.some(
      (j) =>
        !j.criteria?.length ||
        j.criteria.some((c) => !phase.criteria.includes(c)),
    ) ||
    plan.evidence.some((e) => !phase.criteria.includes(e.criterion))
  )
    return (
      "Only schedule jobs and submit evidence for the active phase: " +
      JSON.stringify(phase)
    );
}
