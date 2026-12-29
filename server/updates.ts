import type { Goal } from "./model.ts";
import { updatePrefix, type Updates } from "../shared/messages.ts";

// Keep mandatory updates verbatim. Summarize only explicit successes that
// have a durable task record to inspect, never unclassified legacy reports.
export function coordinatorInstruction(updates: Updates, revision: number) {
  if (updates.length === 1 && typeof updates[0] === "string") return updates[0];
  const full = JSON.stringify(updates);
  if (Buffer.byteLength(full) <= 6000) return full;

  const result: Updates = [];
  const ids: string[] = [];
  let remaining = 4800;
  for (const item of updates) {
    if (
      typeof item === "string" ||
      item.outcome !== "completed" ||
      item.goalRevision !== revision ||
      !item.taskId ||
      item.concerns?.length ||
      item.checks?.failed ||
      item.checks?.skipped
    ) {
      result.push(item);
      continue;
    }
    const brief = {
      ...item,
      task: item.task.slice(0, 80),
      summary: item.summary.slice(0, 160),
      evidenceIds: item.evidenceIds?.slice(0, 4),
      criterionIds: item.criterionIds?.slice(0, 4),
    };
    const size = Buffer.byteLength(JSON.stringify(brief));
    if (size <= remaining) {
      result.push(brief);
      remaining -= size;
    } else ids.push(item.taskId);
  }
  result.push(
    "Completed reports abbreviated. Use get_task for full details." +
      (ids.length
        ? " Additional completions: " +
          ids.slice(0, 64).join(", ") +
          (ids.length > 64 ? " (more in list_tasks)" : "")
        : ""),
  );
  return JSON.stringify(result);
}

export function wakeReason(g: Goal) {
  if (!g.turns.length) return "initial";
  if (!g.coordinator) return "recovery";
  const has = (prefix: string) =>
    g.pending.some(
      (item) => typeof item === "string" && item.startsWith(prefix),
    );
  if (has("User amend:") || has("User answer:")) return "user_update";
  if (has(updatePrefix.question)) return "worker_question";
  if (has("User resumed") || has("Permission request")) return "resume";
  if (has("Recheck ")) return "timed_check";
  if (has(updatePrefix.rework)) return "rework";
  if (has("Plan rejected") || has("Correct the answer")) return "invalid_plan";
  if (has(updatePrefix.dependencies)) return "dependency_failure";
  if (
    g.pending.some(
      (item) =>
        typeof item !== "string" &&
        item.outcome &&
        item.outcome !== "completed",
    )
  )
    return "worker_exception";
  if (g.pending.some((item) => typeof item !== "string"))
    return "worker_reports";
  return "follow_up";
}
