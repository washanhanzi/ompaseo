import { z } from "zod";
import {
  designAdvice,
  ask,
  answer,
  job,
  plan,
  report,
  reportOutcome,
  readUpdates,
  verdict,
  updatePrefix,
  type Ask,
  type CheckResults,
  type Evidence,
  type Updates,
  type Verdict,
} from "../shared/messages.ts";

const streaming = {
  criteria: { role: "coordinator", title: "Planning…" },
  summary: { role: "worker", title: "Writing report…" },
  verdict: { role: "verifier", title: "Writing verdict…" },
} as const;

const titles = {
  PASS: "Verification passed",
  REWORK: "Changes requested",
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
  verdict: z.enum(["PASS", "REWORK"]).optional(),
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

function reportDetails(checks?: CheckResults, concerns?: string[]) {
  return [
    ...(checks
      ? [
          {
            label: "Checks",
            text: `${checks.passed} passed, ${checks.failed} failed, ${checks.skipped} skipped`,
          },
        ]
      : []),
    ...(concerns ?? []).map((text) => ({ label: "Concern", text })),
  ];
}

function questionDetails(q: Ask) {
  return [
    ...(q.context ? [{ label: "Context", text: q.context }] : []),
    ...(q.recommendation
      ? [{ label: "Recommendation", text: q.recommendation }]
      : []),
  ];
}

function reviewDetails(review: Verdict) {
  return review.findings.map((f) => ({
    label: "id" in f && f.id ? f.id + " · " + f.criterion : f.criterion,
    text: [f.evidence, f.gap, f.next_action].filter(Boolean).join("\n"),
  }));
}

type Update = Pick<Message, "title" | "body" | "details">;

function coordinatorUpdate(item: Updates[number]): Update {
  if (typeof item !== "string")
    return {
      title: item.task,
      body: item.summary,
      details: [
        ...evidence(item.evidence ?? []),
        ...(item.evidenceIds?.length
          ? [{ label: "Evidence", text: item.evidenceIds.join(", ") }]
          : []),
        ...reportDetails(item.checks, item.concerns),
      ],
    };

  if (item.startsWith(updatePrefix.question)) {
    const q = ask
      .extend({ taskId: z.string(), questionId: z.string() })
      .safeParse(json(item.slice(updatePrefix.question.length))).data;
    if (q)
      return {
        title: `Worker question ${q.questionId} · ${q.taskId}`,
        body: q.question,
        details: questionDetails(q),
      };
  }
  if (item.startsWith(updatePrefix.dependencies)) {
    const tasks = z
      .array(job.pick({ taskId: true, dependsOn: true }).required())
      .safeParse(json(item.slice(updatePrefix.dependencies.length))).data;
    if (tasks)
      return {
        title: "Prerequisites failed",
        body: "Replan " + tasks.map((t) => t.taskId).join(", "),
        details: tasks.map((t) => ({
          label: t.taskId,
          text: "Depends on " + t.dependsOn.join(", "),
        })),
      };
  }
  const rework = item.startsWith(updatePrefix.rework);
  if (rework || item.startsWith(updatePrefix.stalled)) {
    const review = verdict.safeParse(
      rework
        ? {
            verdict: "REWORK",
            findings: json(item.slice(updatePrefix.rework.length)),
            question: null,
          }
        : json(item.slice(updatePrefix.stalled.length)),
    ).data;
    if (review?.verdict === "REWORK")
      return {
        title: rework ? titles.REWORK : "Still missing evidence",
        body: review.findings.map((f) => f.gap).join("\n"),
        details: reviewDetails(review),
      };
  }
  const legacy = item.match(/^([^\n]+?) \(reported\): ([\s\S]+)$/);
  return {
    title: legacy?.[1] ?? "Next step",
    body: legacy?.[2] ?? item,
    details: [],
  };
}

export function readPrompt(original: string): Message | undefined {
  const coordinator = original.startsWith(
    "You coordinate this goal through independent verification.",
  );
  const worker = original.startsWith(
    "Implement only the bounded assignment below in the project directory.",
  );
  const design = original.startsWith(
    "You are a fresh independent verifier, design review ",
  );
  const verifier =
    design ||
    original.startsWith("You are a fresh independent verifier, review ");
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
    if (context && step === "Plan and begin this goal.")
      return {
        ...base,
        role: "coordinator",
        title: "Goal",
        body: context.request,
        details: changes,
      };
    const batch = readUpdates(step);
    const updates = batch.map(coordinatorUpdate);
    const single = updates.length === 1 ? updates[0] : undefined;
    return {
      ...base,
      role: "coordinator",
      title: single?.title ?? "Updates",
      body:
        single?.body ??
        updates
          .map(({ title, body }, i) => {
            const item = batch[i];
            if (typeof item === "string")
              return title === "Next step" ? body : title + ": " + body;
            return title + " (" + (item.outcome ?? item.status) + "): " + body;
          })
          .join("\n"),
      details: [
        ...updates.flatMap((u) => u.details),
        ...background,
        ...criteria(context?.criteria ?? []),
      ],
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
    title: design ? "Design review" : "Independent review",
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
    if (!field) return;
    const key = ["decision", "jobs", "answers", "inspect"].includes(field)
      ? "criteria"
      : field === "outcome" || field === "question"
        ? "summary"
        : field;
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
  // A malformed plan is never actionable. Keep it available via Show original.
  if (
    data === undefined &&
    /^\s*\{\s*"(decision|criteria)"\s*:/.test(original) &&
    /"jobs"\s*:\s*\[/.test(original)
  )
    return {
      role: "coordinator",
      original,
      title: "Invalid coordinator plan",
      body: "The coordinator returned invalid JSON. No jobs were scheduled from this reply.",
      details: [],
    };
  if (!data || typeof data !== "object") return;
  // The daemon accepts an empty plan. Require recognizable fields in chat.
  if (
    ("jobs" in data && ("ready" in data || "decision" in data)) ||
    "answers" in data ||
    "inspect" in data
  ) {
    const result = plan.safeParse(data).data;
    if (!result) return;
    const { jobs, ready, decision, wake, inspect, answers = [] } = result;
    if (inspect)
      return {
        role: "coordinator",
        original,
        title: "Record lookup",
        body: [inspect.tool, inspect.id].filter(Boolean).join(" "),
        details: [],
      };
    return {
      role: "coordinator",
      original,
      title: ready ? "Review requested" : "Coordinator plan",
      body:
        decision ??
        [...answers.map((a) => a.answer), ...jobs.map((j) => j.task)].join(
          "\n",
        ),
      details: [
        ...answers.map((a) => ({ label: a.questionId, text: a.answer })),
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
        details: questionDetails(q),
      };
  }
  if ("summary" in data && "evidence" in data) {
    const result = report.safeParse(data).data;
    if (!result) return;
    const outcome = reportOutcome(result);
    return {
      role: "worker",
      original,
      title: outcome ? "Worker · " + outcome : "Worker report",
      body: result.summary,
      details: [
        ...reportDetails(result.checks, result.concerns),
        ...evidence(result.evidence),
      ],
    };
  }
  const advice = designAdvice.safeParse(data).data;
  if (advice)
    return {
      role: "verifier",
      original,
      title: "Design review",
      body: advice.recommendation,
      details: [
        { label: "Cause", text: advice.cause },
        { label: "Alternatives", text: advice.alternatives },
        { label: "Checks", text: advice.checks },
      ],
    };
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
        : review.findings.map((f) => f.gap).join("\n"),
    details: [
      ...reviewDetails(review),
      ...(review.resolutions ?? []).map((r) => ({
        label: r.id + " · " + r.evidenceId,
        text: r.verification,
      })),
    ],
  };
}
