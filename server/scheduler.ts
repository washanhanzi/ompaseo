import type { Goal, Job, Observation, PlannedJob, Task } from "./model.ts";

export function occupied(task: Task) {
  return ["queued", "running", "waiting", "unknown"].includes(task.status);
}

// A new attempt changes the inputs of earlier downstream checks, including
// indirect consumers. Keep the original evidence on disk for inspection.
export function dependentTasks(g: Goal, taskId: string) {
  const changed = new Set([taskId]);
  const dependents = new Set<Task>();
  const children = new Map<string, Task[]>();
  const attempts = new Map(g.attempts.map((a) => [a.id, a]));
  for (const task of g.tasks) {
    if (task.revision !== g.revision) continue;
    const latest = attempts.get(task.attempts.at(-1)!);
    for (const id of latest?.dependsOn ?? []) {
      if (!children.has(id)) children.set(id, []);
      children.get(id)!.push(task);
    }
  }
  for (const id of changed)
    for (const child of children.get(id) ?? []) {
      if (changed.has(child.id)) continue;
      dependents.add(child);
      changed.add(child.id);
    }
  return [...dependents];
}

// Validate the combined graph before committing any part of the new plan.
// An unstarted retry shadows the prior result for the same logical task.
export function validateJobs(
  g: Goal,
  jobs: Job[],
): { jobs: PlannedJob[] } | { error: string } {
  const tasks = new Map(g.tasks.map((t) => [t.id, t]));
  const pending = new Map(g.backlog.map((job) => [job.taskId, job]));
  const reserved = new Set([...tasks.keys(), ...pending.keys()]);
  for (const job of jobs) if (job.taskId) reserved.add(job.taskId);
  const planned: PlannedJob[] = [];
  let n = 1;
  for (const job of jobs) {
    let id = job.taskId;
    if (!id) {
      const matches = g.tasks.filter((t) => t.task === job.task);
      if (
        matches.length > 1 ||
        [...pending.values()].some((other) => other.task === job.task)
      )
        return { error: "Ambiguous or duplicate task name: " + job.task };
      while (reserved.has("T" + n)) n++;
      id = matches[0]?.id ?? "T" + n++;
      reserved.add(id);
    }
    const prior = tasks.get(id);
    if (pending.has(id) || (prior && occupied(prior)))
      return { error: "Duplicate or active task ID: " + id };
    if (prior && dependentTasks(g, id).some(occupied))
      return { error: "Wait for running dependents before retrying " + id };
    const assignment = { ...job, taskId: id };
    pending.set(id, assignment);
    planned.push(assignment);
  }

  // A cycle only exists among unstarted jobs. Historical attempts have
  // already consumed their inputs and do not depend on a future retry.
  const visited = new Set<string>();
  const visiting = new Set<string>();
  function check(id: string): string | undefined {
    if (visited.has(id)) return;
    if (visiting.has(id)) return "Dependency cycle at " + id;
    const job = pending.get(id);
    if (!job)
      return tasks.get(id)?.revision === g.revision
        ? undefined
        : "Unknown or obsolete dependency: " + id;
    visiting.add(id);
    for (const parent of job.dependsOn ?? []) {
      const error = check(parent);
      if (error) return error;
    }
    visiting.delete(id);
    visited.add(id);
  }
  for (const id of pending.keys()) {
    const error = check(id);
    if (error) return { error };
  }
  return { jobs: planned };
}

function dependencies(g: Goal) {
  const pending = new Set(g.backlog.map((j) => j.taskId));
  const tasks = new Map(g.tasks.map((t) => [t.id, t]));
  return (id: string) => {
    if (pending.has(id)) return "waiting";
    const task = tasks.get(id);
    if (!task || task.revision !== g.revision) return "blocked";
    if (task.status === "completed") return "ready";
    return occupied(task) ? "waiting" : "blocked";
  };
}

export function blockedJobs(g: Goal): PlannedJob[] {
  const state = dependencies(g);
  const blocked = new Set<string>();
  const children = new Map<string, string[]>();
  for (const job of g.backlog) {
    for (const parent of job.dependsOn ?? []) {
      if (state(parent) === "blocked") blocked.add(job.taskId);
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent)!.push(job.taskId);
    }
  }
  // Set iteration also visits descendants added during this traversal.
  for (const id of blocked)
    for (const child of children.get(id) ?? []) blocked.add(child);
  return g.backlog.filter((job) => blocked.has(job.taskId));
}

// Treat free-form scopes, globs and unsafe path segments as exclusive.
// Compare whole segments and fold case for case-insensitive checkouts.
function literal(scope: string) {
  const path = scope.replace(/\/$/, "").toLowerCase();
  return path.split("/").every((s) => /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/.test(s))
    ? path + "/"
    : "";
}

export function scopesOverlap(a: string, b: string) {
  const left = literal(a);
  const right = literal(b);
  return left.startsWith(right) || right.startsWith(left);
}

export function eligibleJobs(g: Goal, view: Observation): PlannedJob[] {
  if (view.unknown) return [];
  const state = dependencies(g);
  const attempts = new Map(g.attempts.map((a) => [a.id, a]));
  const taken = g.tasks.filter(
    (t) => occupied(t) || view.agents[t.owner]?.busy,
  );
  const scopes = taken.map(
    (t) => attempts.get(t.attempts.at(-1)!)?.scope ?? "",
  );
  const ready: PlannedJob[] = [];
  for (const job of g.backlog) {
    if (scopes.length >= (g.config.maxWorkers ?? 8)) break;
    if (taken.some((t) => t.id === job.taskId)) continue;
    if (job.dependsOn?.some((id) => state(id) !== "ready")) continue;
    if (scopes.some((other) => scopesOverlap(job.scope, other))) continue;
    ready.push(job);
    scopes.push(job.scope);
  }
  return ready;
}
