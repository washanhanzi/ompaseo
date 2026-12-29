import type { Goal } from "./model.ts";

const targetBytes = 32 * 1024;

function evidenceHints(g: Goal) {
  const hints = new Map(
    g.criteria.map((text) => [
      text,
      { count: 0, latestId: undefined as string | undefined },
    ]),
  );
  for (const e of g.evidence) {
    if (e.goalRevision !== g.revision) continue;
    const hint = hints.get(e.criterion);
    if (hint) {
      hint.count++;
      hint.latestId = e.id;
    }
  }
  return g.criterionIndex.flatMap(({ id, text }) => {
    const hint = hints.get(text);
    return hint ? [{ criterionId: id, ...hint }] : [];
  });
}

function unresolvedReview(g: Goal) {
  const review = g.reviews.findLast(
    (r) => !r.invalid && r.snapshot.revision === g.revision && r.verdict,
  );
  const verdict = review?.verdict;
  if (!review || !verdict || verdict.verdict === "PASS") return;
  return {
    id: review.id,
    ...verdict,
    findings: verdict.findings.map(
      ({ criterion, gap, next_action, path, taskId }) => ({
        criterion,
        gap,
        next_action,
        path,
        taskId,
      }),
    ),
  };
}

// The prompt supplies the original request, amendments and active criteria.
// Recovery must remain actionable even if those or open issues exceed budget.
export function recovery(g: Goal) {
  const latest = new Map(g.attempts.map((a) => [a.id, a]));
  const queued = new Set(g.backlog.map((j) => j.taskId));
  const activeTasks = g.tasks.flatMap(
    ({ id, task, owner, status, revision, attempts }) => {
      if (
        queued.has(id) ||
        ["completed", "verified", "reported"].includes(status)
      )
        return [];
      const live = ["queued", "running", "waiting", "unknown"].includes(status);
      if (!live && revision !== g.revision) return [];
      const attempt = latest.get(attempts.at(-1)!);
      return [
        {
          id,
          task,
          owner,
          status,
          revision,
          scope: attempt?.scope,
          dependsOn: attempt?.dependsOn,
          summary: attempt?.result,
          concerns: attempt?.concerns,
          checks: attempt?.checkResults,
        },
      ];
    },
  );
  const pinned = new Set(g.pinnedDecisions);
  const decisions: { id: string; text: string }[] = [];
  const recentTasks: {
    id: string;
    task: string;
    status: string;
    summary?: string;
  }[] = [];
  const state = {
    revision: g.revision,
    activeTasks,
    backlog: g.backlog.map(({ taskId, task, scope, dependsOn }) => ({
      taskId,
      task,
      scope,
      dependsOn,
    })),
    questions: g.questions
      .filter(
        (q) => !q.invalid && q.revision === g.revision && !q.deliveryTurnId,
      )
      .map(
        ({
          id,
          taskId,
          question,
          context,
          recommendation,
          blocking,
          answer,
        }) => ({
          questionId: id,
          taskId,
          question,
          context,
          recommendation,
          blocking,
          answer,
        }),
      ),
    review: unresolvedReview(g),
    wake: g.wake,
    reviewWhenComplete: g.reviewWhenComplete,
    allowScopedRework: g.allowScopedRework,
    skillIds: Object.keys(g.skillInstructions),
    latestDecision: g.decisions.length ? "D" + g.decisions.length : undefined,
    pinnedDecisions: [...pinned].map((id) => ({
      id,
      text: g.decisions[Number(id.slice(1)) - 1],
    })),
    evidence: evidenceHints(g),
    taskCount: g.tasks.length,
    decisions,
    recentTasks,
  };

  // Count actual serialized bytes including quoting and Unicode. Prioritize
  // recent decisions, skipping oversized entries rather than splitting rules.
  let remaining = targetBytes - Buffer.byteLength(JSON.stringify(state));
  function include<T>(records: T[], record: T) {
    const bytes =
      Buffer.byteLength(JSON.stringify(record)) + Number(records.length > 0);
    if (bytes > remaining) return;
    records.push(record);
    remaining -= bytes;
  }
  for (let i = g.decisions.length - 1; i >= 0 && remaining > 0; i--) {
    const id = "D" + (i + 1);
    if (!pinned.has(id)) include(decisions, { id, text: g.decisions[i] });
  }
  for (let i = g.tasks.length - 1; i >= 0 && remaining > 0; i--) {
    const { id, task, revision, status, attempts } = g.tasks[i];
    if (
      revision !== g.revision ||
      queued.has(id) ||
      !["completed", "verified", "reported"].includes(status)
    )
      continue;
    const summary = latest.get(attempts.at(-1)!)?.result;
    include(recentTasks, {
      id,
      task,
      status,
      summary:
        summary && summary.length > 320
          ? summary.slice(0, 319).replace(/[\uD800-\uDBFF]$/, "") + "…"
          : summary,
    });
  }
  return state;
}
