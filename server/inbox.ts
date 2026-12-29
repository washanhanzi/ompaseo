import { pageSize, type Board } from "../shared/inbox.ts";
import { currentEvidence, type Goal } from "./model.ts";
import { turnCounts } from "./usage.ts";

function card(
  g: Goal,
  hosts: Board["hosts"],
  errors: ReadonlyMap<string, string>,
): Board["goals"][number] {
  const last = g.reviews.at(-1);
  const projectPath =
    g.workspaceSource?.kind === "worktree"
      ? g.workspaceSource.cwd
      : g.target.cwd;
  const active = new Set(g.active);
  for (const t of g.turns)
    if (t.phase === "queued" || t.phase === "sent")
      active.add(t.role + " · " + t.phase + " · " + t.agent.slice(0, 8));
  for (const q of g.questions)
    if (!q.invalid && q.revision === g.revision && !q.deliveryTurnId)
      active.add(
        q.taskId +
          " · " +
          q.id +
          (q.answer ? " · answer queued" : " · awaiting coordinator"),
      );
  if (g.wake)
    active.add(g.wake.reason + " · " + new Date(g.wake.at).toISOString());
  return {
    id: g.id,
    name: g.config.name,
    request: g.request,
    target:
      (hosts.find((h) => h.host === g.target.host)?.label ?? g.target.host) +
      " · " +
      g.target.cwd,
    project:
      g.target.workspaceName ??
      (projectPath.split(/[\\/]/).pop() || projectPath),
    workspace: g.target.workspaceId
      ? {
          workspaceId: g.target.workspaceId,
          serverId: g.target.host === "local" ? undefined : g.target.host,
        }
      : undefined,
    turns: turnCounts(g),
    status: g.status,
    permission: !!g.permission,
    active: [...active],
    reason: errors.get(g.id) ?? g.reason,
    verdict:
      last?.invalid ??
      last?.verdict?.verdict ??
      (last ? "Review in progress" : "Awaiting review"),
    evidenceCount: g.evidence.length,
    revision: g.revision,
  };
}

function resolved(g: Goal) {
  return g.status === "DONE" || g.status === "CANCELLED";
}

function newestPage<T>(items: T[], offset: number) {
  const end = Math.max(0, items.length - offset);
  return items.slice(Math.max(0, end - pageSize), end).reverse();
}

export function activeGoals(
  all: Iterable<Goal>,
  hosts: Board["hosts"],
  errors: ReadonlyMap<string, string>,
) {
  let historyCount = 0;
  const goals: Board["goals"] = [];
  for (const g of all) {
    if (resolved(g)) historyCount++;
    else goals.push(card(g, hosts, errors));
  }
  return { goals: goals.reverse(), historyCount };
}

export function historyPage(
  all: Iterable<Goal>,
  hosts: Board["hosts"],
  errors: ReadonlyMap<string, string>,
  offset: number,
) {
  const history = [...all]
    .filter(resolved)
    .sort(
      (a, b) =>
        (a.createdAt ?? 0) - (b.createdAt ?? 0) || a.id.localeCompare(b.id),
    );
  return newestPage(history, offset).map((g) => card(g, hosts, errors));
}

export function evidencePage(
  g: Goal | undefined,
  revision: number,
  offset: number,
) {
  if (!g) throw Error("Unknown goal");
  if (g.revision !== revision)
    throw Error("Goal changed. Reopen evidence to refresh.");
  const current = new Set(currentEvidence(g));
  return newestPage(g.evidence, offset).map(
    (e) =>
      e.id +
      (e.goalRevision !== g.revision
        ? " · previous revision · "
        : current.has(e)
          ? " · "
          : " · superseded · ") +
      e.criterion +
      " · " +
      e.path +
      " @ " +
      e.revision +
      " · " +
      e.check,
  );
}
