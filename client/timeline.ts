import { z } from "zod";
import {
  job,
  plan,
  report,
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

const goal = z.object({
  goalId: z.string().min(1),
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
  // The goal and assignment each occupy one JSON line. Skip the growing history.
  const context = goal.safeParse(
    json(original.match(/\nGoal: (.+)\n/)?.[1] ?? ""),
  ).data;
  if (!context) return;
  const { goalId, request, amendments } = context;
  const base = { goalId, original };
  const changes = amendments.map((text) => ({ label: "Amendment", text }));
  if (coordinator) {
    const step = original.match(
      /\nNext step: ([\s\S]+)\nOutput \{"criteria":/,
    )?.[1];
    if (!step) return;
    const initial = step === "Plan and begin this goal.";
    const update = step.match(/^([^\n]+?) \(reported\): ([\s\S]+)$/);
    return {
      ...base,
      role: "coordinator",
      title: initial ? "Goal" : (update?.[1] ?? "Next step"),
      body: initial ? request : (update?.[2] ?? step),
      details: initial
        ? changes
        : [
            { label: "Goal", text: request },
            ...changes,
            ...criteria(context.criteria),
          ],
    };
  }
  if (worker) {
    const task = job.safeParse(
      json(original.match(/\nAssignment: (.+)\nOutput /)?.[1] ?? ""),
    ).data;
    if (!task) return;
    return {
      ...base,
      role: "worker",
      title: task.task,
      body: task.brief,
      details: [
        { label: "Scope", text: task.scope },
        { label: "Checks", text: task.checks },
        { label: "Skills", text: task.skills },
        { label: "Goal", text: request },
        ...changes,
      ],
    };
  }
  if (!original.includes("\nFrozen snapshot: ")) return;
  return {
    ...base,
    role: "verifier",
    title: "Independent review",
    body: request,
    details: [...changes, ...criteria(context.criteria)],
  };
}

export function readReply(
  original: string,
  phase: "streaming" | "complete",
): Message | undefined {
  // Match the first field in each output template without parsing partial JSON.
  if (phase === "streaming") {
    const key = original.match(/^\s*\{\s*"(\w+)"\s*:/)?.[1];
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
  if ("summary" in data && "evidence" in data) {
    const result = report.safeParse(data).data;
    if (!result) return;
    return {
      role: "worker",
      original,
      title: "Worker report",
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
