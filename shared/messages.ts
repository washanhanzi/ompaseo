import { z } from "zod";

export const text = z.string().trim().min(1).max(8000);
const evidence = z.object({
  criterion: text,
  path: text,
  revision: text,
  check: text,
});
export const job = z.object({
  task: text,
  brief: text,
  scope: text,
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
export const report = z.object({ summary: text, evidence: z.array(evidence) });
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
