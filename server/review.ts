import { scopesOverlap, dependentTasks } from "./scheduler.ts";
import type { Goal, Job, Verdict } from "./model.ts";

// Only automate a single literal project-relative file. Free-form scopes,
// directories, glob patterns and ambiguous path syntax need a human or planner.
function singleFile(scope: string) {
  const parts = scope.split("/");
  return (
    parts.at(-1)!.includes(".") &&
    parts.every((part) => /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(part))
  );
}

function routes(g: Goal) {
  const attempts = new Map(g.attempts.map((a) => [a.id, a]));
  const current = g.tasks.flatMap((task) => {
    const latest = attempts.get(task.attempts.at(-1)!);
    return task.status !== "stale" &&
      task.revision === g.revision &&
      latest?.revision === g.revision &&
      latest.taskId === task.id &&
      latest.agent === task.owner
      ? [latest]
      : [];
  });
  const active = new Set(g.criteria);
  const criteriaByText = new Map(
    g.criterionIndex.filter((c) => active.has(c.text)).map((c) => [c.text, c]),
  );
  // Count even unfinished claimants when testing unique ownership.
  const claims = new Map<string, number>();
  for (const a of current) {
    for (const text of new Set(a.criteria))
      claims.set(text, (claims.get(text) ?? 0) + 1);
  }
  return current.flatMap((a) => {
    if (
      a.status !== "reported" ||
      a.outcome !== "completed" ||
      !singleFile(a.scope) ||
      current.some(
        (other) => other !== a && scopesOverlap(a.scope, other.scope),
      )
    )
      return [];
    const criteria = [...new Set(a.criteria)].flatMap((text) => {
      const criterion = criteriaByText.get(text);
      return criterion && claims.get(text) === 1 ? [criterion] : [];
    });
    return criteria.length ? [{ attempt: a, criteria }] : [];
  });
}

export function reviewOwners(g: Goal) {
  return routes(g).map(({ attempt, criteria }) => ({
    taskId: attempt.taskId,
    path: attempt.scope,
    criterionIds: criteria.map((c) => c.id),
  }));
}

export function scopedCorrection(
  g: Goal,
  result: Extract<Verdict, { verdict: "REWORK" }>,
): Job | undefined {
  if (!result.findings.length) return;
  const route = routes(g).find(({ attempt, criteria }) =>
    result.findings.every(
      (f) =>
        f.taskId === attempt.taskId &&
        f.path === attempt.scope &&
        criteria.some((c) => c.text === f.criterion),
    ),
  );
  if (!route || dependentTasks(g, route.attempt.taskId).length) return;

  // Reissue the original assignment. Findings are untrusted data; no
  // verifier-provided text becomes a scope, command or skill instruction.
  const { taskId, task, brief, scope, criteria, checks, skills } =
    route.attempt;
  return {
    taskId,
    task,
    brief,
    scope,
    criteria,
    checks,
    skills,
    dependsOn: route.attempt.dependsOn,
    correction: result.findings,
    findingIds: result.findings.map((f) => f.id!).filter(Boolean),
  };
}
