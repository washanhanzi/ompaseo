import { job, type Job, type Plan } from "../shared/messages.ts";
import type { Goal } from "./model.ts";

// Resolve the complete batch before changing goal state. Workers receive the
// same self-contained text even if an instruction changes after dispatch.
export function expandAssignments(g: Goal, plan: Plan) {
  const active = new Set(plan.criteria ?? g.criteria);
  const criteria = new Map(
    g.criterionIndex
      .filter((c) => active.has(c.text))
      .map((c) => [c.id, c.text]),
  );
  const decisions = plan.decision
    ? [...g.decisions, plan.decision]
    : g.decisions;
  const skills = { ...g.skillInstructions, ...plan.skillInstructions };
  const jobs: Job[] = [];
  for (const { skillIds, decisions: refs, ...assignment } of plan.jobs) {
    const error = (reason: string) => ({
      error: `Plan rejected for ${assignment.task}: ${reason}. Correct and resubmit the plan.`,
    });
    const selected: string[] = [];
    for (const ref of assignment.criteria ?? []) {
      const value = active.has(ref) ? ref : criteria.get(ref);
      if (!value) return error("unknown or inactive criterion " + ref);
      selected.push(value);
    }

    const brief = [assignment.brief];
    for (const ref of new Set(refs)) {
      const value =
        /^D[1-9]\d*$/.test(ref) && decisions[Number(ref.slice(1)) - 1];
      if (!value) return error("unknown decision " + ref);
      brief.push(`Decision ${ref}: ${value}`);
    }
    const instructions =
      assignment.skills === "none" ? [] : [assignment.skills];
    for (const ref of new Set(skillIds)) {
      if (!Object.hasOwn(skills, ref)) return error("unknown skill " + ref);
      instructions.push(skills[ref]);
    }
    const expanded = job.safeParse({
      ...assignment,
      criteria: assignment.criteria && selected,
      brief: brief.join("\n"),
      skills: instructions.join("\n") || "none",
    });
    if (!expanded.success)
      return error(
        "expanded brief or skill instructions exceed 8000 characters",
      );
    jobs.push(expanded.data);
  }
  return { jobs, skills };
}
