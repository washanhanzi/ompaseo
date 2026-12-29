import type { Inspect } from "../shared/messages.ts";
import { readDocument } from "./documents.ts";
import type { Goal } from "./model.ts";

// Page the serialized value, including unusually long individual commands.
// A continuation uses the same tool and ID with the returned UTF-16 offset.
export function lookup(g: Goal, { tool, id, offset = 0 }: Inspect): string {
  if (tool === "list_tasks") {
    const queued = new Set(g.backlog.map((j) => j.taskId));
    const visible = [
      ...g.tasks.filter((t) => !queued.has(t.id)),
      ...g.backlog.map((job) => ({
        id: job.taskId,
        task: job.task,
        status: "pending",
        revision: g.revision,
      })),
    ];
    const tasks = visible.slice(offset, offset + 12).map((t) => ({
      id: t.id,
      task: t.task.slice(0, 120),
      status: t.status,
      revision: t.revision,
    }));
    const next = offset + tasks.length;
    return JSON.stringify({
      tasks,
      nextOffset: next < visible.length ? next : undefined,
    });
  }
  if (!id) return "An ID is required.";
  if (tool === "get_document") {
    const markdown = readDocument(g, id);
    if (markdown === undefined) return "Unknown document in this goal.";
    let end = offset + 4000;
    if (/[\uD800-\uDBFF]/.test(markdown.charAt(end - 1))) end--;
    return JSON.stringify({
      id,
      markdown: markdown.slice(offset, end),
      nextOffset: end < markdown.length ? end : undefined,
    });
  }
  let result: unknown;
  switch (tool) {
    case "get_task": {
      result = g.backlog.find((j) => j.taskId === id);
      if (result) break;
      const task = g.tasks.find((t) => t.id === id);
      if (task)
        result = {
          ...task,
          latest: g.attempts.find((a) => a.id === task.attempts.at(-1)),
        };
      break;
    }
    case "get_evidence":
      result = g.evidence.find((e) => e.id === id);
      break;
    case "get_decision":
      if (/^D[1-9]\d*$/.test(id)) result = g.decisions[Number(id.slice(1)) - 1];
      break;
    case "get_review": {
      const review = g.reviews.find((r) => r.id === id);
      if (review)
        result = {
          revision: review.snapshot.revision,
          invalid: review.invalid,
          verdict: review.verdict,
          advice: review.advice,
        };
    }
  }
  if (result === undefined) return "Unknown record in this goal.";
  const value = JSON.stringify(result);
  const end = offset + 4000;
  if (!offset && value.length <= end) return value;
  return JSON.stringify({
    id,
    fragment: value.slice(offset, end),
    nextOffset: end < value.length ? end : undefined,
  });
}

export function recordLookup(g: Goal, input: Inspect) {
  const counts = (g.lookups ??= {});
  counts[input.tool] = (counts[input.tool] ?? 0) + 1;
  return lookup(g, input);
}
