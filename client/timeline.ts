import { z } from "zod";
import {
  ask,
  answer,
  job,
  plan,
  report,
  readUpdates,
  verdict,
  type Evidence,
} from "../shared/messages.ts";

const streaming = {
  criteria: { role: "coordinator", title: "Planning…" },
  summary: { role: "worker", title: "Writing report…" },
  verdict: { role: "verifier", title: "Writing verdict…" },
} as const;

const titles = {
  PASS: "Verification passed",
  REWORK: "Changes requested",
  NEEDS_USER: "Input needed",
};

const identity = z.object({ goalId: z.string().min(1) });
const goal = identity.extend({
  request: z.string(),
  criteria: z.array(z.string()),
  amendments: z.array(z.string()),
});

export const message = z.object({
  role: z.enum(["coordinator", "worker", "verifier"]),
  goalId: z.string().optional(),
  title: z.string(),
  streaming: z.boolean().optional(),
  verdict: z.enum(["PASS", "REWORK", "NEEDS_USER"]).optional(),
  body: z.string(),
  details: z.array(z.object({ label: z.string(), text: z.string() })),
  original: z.string(),
});
export type Message = z.infer<typeof message>;

function json(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function criteria(items: string[]) {
  return items.map((text, i) => ({ label: `Criterion ${i + 1}`, text }));
}

function evidence(items: Evidence[]) {
  return items.map(({ criterion, path, revision, check }) => ({
    label: path,
    text: [criterion, check, revision].join("\n"),
  }));
}

export function readPrompt(original: string): Message | undefined {
  const coordinator = original.startsWith(
    "You coordinate this goal through independent verification.",
  );
  const worker = original.startsWith(
    "Implement only the bounded assignment below in the project directory.",
  );
  const verifier = original.startsWith(
    "You are a fresh independent verifier, review ",
  );
  if (!coordinator && !worker && !verifier) return;
  // Older chats include full goal context even on updates and assignments.
  const raw = json(original.match(/\nGoal: (.+)\n/)?.[1] ?? "");
  const id = identity.safeParse(raw).data;
  if (!id) return;
  const context = goal.safeParse(raw).data;
  const base = { ...id, original };
  const changes = (context?.amendments ?? []).map((text) => ({
    label: "Amendment",
    text,
  }));
  const background = context
    ? [{ label: "Goal", text: context.request }, ...changes]
    : [];
  if (coordinator) {
    const step = original.match(
      /\nNext step: ([\s\S]+)\nOutput \{"criteria":/,
    )?.[1];
    if (!step) return;
    const batch = readUpdates(step);
    if (batch.some((item) => typeof item !== "string")) {
      const single = batch.length === 1 ? batch[0] : undefined;
      return {
        ...base,
        role: "coordinator",
        title: single && typeof single !== "string" ? single.task : "Updates",
        body: batch
          .map((item) => {
            if (typeof item === "string") return item;
            return single
              ? item.summary
              : item.task +
                  " (" +
                  (item.outcome ?? item.status) +
                  "): " +
                  item.summary;
          })
          .join("\n"),
        details: batch.flatMap((item) =>
          typeof item === "string"
            ? []
            : [
                ...evidence(item.evidence ?? []),
                ...(item.evidenceIds?.length
                  ? [{ label: "Evidence", text: item.evidenceIds.join(", ") }]
                  : []),
                ...(item.concerns ?? []).map((text) => ({
                  label: "Concern",
                  text,
                })),
              ],
        ),
      };
    }
    const initial = context && step === "Plan and begin this goal.";
    const update = step.match(/^([^\n]+?) \(reported\): ([\s\S]+)$/);
    return {
      ...base,
      role: "coordinator",
      title: initial ? "Goal" : (update?.[1] ?? "Next step"),
      body: initial ? context.request : (update?.[2] ?? batch.join("\n")),
      details: initial
        ? changes
        : [...background, ...criteria(context?.criteria ?? [])],
    };
  }
  if (worker) {
    const task = job
      .extend({
        answers: z.array(answer.extend({ question: z.string() })).optional(),
      })
      .safeParse(
        json(original.match(/\nAssignment: (.+)\nOutput /)?.[1] ?? ""),
      ).data;
    if (!task) return;
    return {
      ...base,
      role: "worker",
      title: task.task,
      body: task.brief,
      details: [
        ...(task.answers ?? []).map((a) => ({
          label: a.question,
          text: a.answer,
        })),
        { label: "Scope", text: task.scope },
        { label: "Checks", text: task.checks },
        { label: "Skills", text: task.skills },
        ...criteria(task.criteria ?? []),
        ...background,
      ],
    };
  }
  if (!context || !original.includes("\nFrozen snapshot: ")) return;
  return {
    ...base,
    role: "verifier",
    title: "Independent review",
    body: context.request,
    details: [...changes, ...criteria(context.criteria)],
  };
}

export function readReply(
  original: string,
  phase: "streaming" | "complete",
): Message | undefined {
  // Match the first field in each output template without parsing partial JSON.
  if (phase === "streaming") {
    const field = original.match(/^\s*\{\s*"(\w+)"\s*:/)?.[1];
    const key = field === "decision" || field === "jobs" ? "criteria" : field;
    if (key !== "criteria" && key !== "summary" && key !== "verdict") return;
    return {
      ...streaming[key],
      original,
      streaming: true,
      body: "",
      details: [],
    };
  }
  if (!original.trimStart().startsWith("{")) return;
  const data = json(original);
  if (!data || typeof data !== "object") return;
  // The daemon accepts an empty plan. Require recognizable fields in chat.
  if ("jobs" in data && "ready" in data && "evidence" in data) {
    const result = plan.safeParse(data).data;
    if (!result) return;
    const { jobs, ready, decision, wake } = result;
    return {
      role: "coordinator",
      original,
      title: ready ? "Review requested" : "Coordinator plan",
      body: decision ?? jobs.map((j) => j.task).join("\n"),
      details: [
        ...jobs.map((j) => ({ label: j.task, text: j.brief })),
        ...(wake
          ? [{ label: `Recheck in ${wake.seconds}s`, text: wake.reason }]
          : []),
        ...criteria(result.criteria ?? []),
        ...evidence(result.evidence),
      ],
    };
  }
  if ("question" in data && !("verdict" in data)) {
    const q = ask.safeParse(data).data;
    if (q)
      return {
        role: "worker",
        original,
        title: q.blocking ? "Waiting for coordinator" : "Worker question",
        body: q.question,
        details: [
          ...(q.context ? [{ label: "Context", text: q.context }] : []),
          ...(q.recommendation
            ? [{ label: "Recommendation", text: q.recommendation }]
            : []),
        ],
      };
  }
  if ("summary" in data && "evidence" in data) {
    const result = report.safeParse(data).data;
    if (!result) return;
    return {
      role: "worker",
      original,
      title: result.outcome ? "Worker · " + result.outcome : "Worker report",
      body: result.summary,
      details: evidence(result.evidence),
    };
  }
  if (!("verdict" in data)) return;
  const review = verdict.safeParse(data).data;
  if (!review) return;
  return {
    role: "verifier",
    original,
    verdict: review.verdict,
    title: titles[review.verdict],
    body:
      review.verdict === "PASS"
        ? review.findings.length +
          (review.findings.length === 1
            ? " criterion checked"
            : " criteria checked")
        : (review.question ?? review.findings.map((f) => f.gap).join("\n")),
    details: [
      ...(review.verdict === "NEEDS_USER"
        ? [{ label: review.dependency, text: review.why_blocked }]
        : []),
      ...review.findings.map((f) => ({
        label: f.criterion,
        text: [f.evidence, f.gap, f.next_action].filter(Boolean).join("\n"),
      })),
    ],
  };
}
