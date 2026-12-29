import { z } from "zod";

export const text = z.string().trim().min(1).max(8000);
const evidence = z.object({
  criterion: text,
  path: text,
  revision: text,
  check: text,
});
const taskId = z.string().regex(/^T[1-9]\d{0,8}$/);
export const job = z.object({
  taskId: taskId.optional(),
  task: text,
  brief: text,
  scope: text,
  criteria: z.array(text).optional(),
  checks: text,
  skills: text,
});
export const plan = z.object({
  criteria: z.array(text).min(1).optional(),
  decision: text.optional(),
  jobs: z.array(job).max(8).default([]),
  evidence: z.array(evidence).default([]),
  wake: z
    .object({ reason: text, seconds: z.number().int().positive().max(86400) })
    .optional(),
  ready: z.boolean().default(false),
});
const outcome = z.enum([
  "completed",
  "partial",
  "blocked",
  "needs_decision",
  "failed",
]);
export type WorkerOutcome = z.infer<typeof outcome>;
export const report = z.object({
  // Old sessions did not distinguish a valid response from success.
  outcome: outcome.optional(),
  summary: text,
  evidence: z.array(evidence),
});
const updates = z.array(
  z.union([
    z.string(),
    report.extend({
      task: text,
      status: z.enum(["reported", "failed"]),
      taskId: taskId.optional(),
      attemptId: text.optional(),
      goalRevision: z.number().int().optional(),
    }),
  ]),
);
export type Updates = z.infer<typeof updates>;

// Single instructions and older goal records contain plain text.
export function readUpdates(step: string): Updates {
  if (step.startsWith("[")) {
    try {
      return updates.parse(JSON.parse(step));
    } catch {
      // Preserve plain text that happens to start with a bracket.
    }
  }
  return [step];
}

const finding = z.object({
  criterion: text,
  evidence: text,
  gap: text,
  next_action: text,
});
const satisfied = z.object({
  criterion: text,
  evidence: text,
  gap: z.null().optional(),
  next_action: z.null().optional(),
});
const gaps = z
  .array(z.union([finding, satisfied]))
  .transform((items) =>
    items.filter((item): item is z.infer<typeof finding> => !!item.gap),
  )
  .pipe(z.array(finding).min(1));
export const verdict = z.discriminatedUnion("verdict", [
  z.object({
    verdict: z.literal("PASS"),
    question: z.null(),
    findings: z.array(satisfied).min(1),
  }),
  z.object({
    verdict: z.literal("REWORK"),
    findings: gaps,
    question: z.null(),
  }),
  z.object({
    verdict: z.literal("NEEDS_USER"),
    findings: gaps,
    question: text,
    dependency: text,
    why_blocked: text,
  }),
]);
export type Verdict = z.infer<typeof verdict>;
export type Job = z.infer<typeof job>;
export type Evidence = z.infer<typeof evidence>;
