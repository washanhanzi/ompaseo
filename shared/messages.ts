import { z } from "zod";

export const text = z.string().trim().min(1).max(8000);
const findingId = z.string().regex(/^F[1-9]\d*$/);
const evidence = z.object({
  regression: z
    .object({
      findingId,
      reproduction: text,
      result: text,
      preservation: text,
      dispute: text.optional(),
    })
    .optional(),
  criterion: text,
  path: text,
  revision: text,
  check: text,
});
const taskId = z.string().regex(/^T[1-9]\d{0,8}$/);
export const job = z.object({
  findingIds: z.array(findingId).max(64).optional(),
  taskId: taskId.optional(),
  dependsOn: z.array(taskId).max(64).optional(),
  fresh: z.boolean().optional(),
  task: text,
  brief: text,
  scope: text,
  criteria: z.array(text).optional(),
  decisions: z.array(text).optional(),
  checks: text,
  skills: text.default("none"),
  skillIds: z.array(text).optional(),
});
export const inspect = z.object({
  tool: z.enum([
    "get_document",
    "get_task",
    "get_evidence",
    "get_decision",
    "get_review",
    "list_tasks",
  ]),
  id: text.optional(),
  offset: z.number().int().nonnegative().optional(),
});
export const ask = z.object({
  question: text,
  context: text.optional(),
  recommendation: text.optional(),
  blocking: z.boolean().default(true),
});
export const answer = z.object({
  questionId: text,
  answer: text,
});
export type Ask = z.infer<typeof ask>;
export type Answer = z.infer<typeof answer>;
const changes = z
  .array(
    z.object({
      repository: text,
      commits: z
        .array(z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/))
        .default([]),
      files: z.array(text).default([]),
    }),
  )
  .optional()
  .catch(undefined);
export type Changes = z.infer<typeof changes>;
const documentUpdate = z.object({
  id: z.string().regex(/^[A-Z][A-Z0-9_-]{0,62}\.md$/),
  markdown: z.string().min(1).max(32000),
  append: z.boolean().optional(),
});
export const plan = z.object({
  resetContext: z.boolean().optional(),
  documents: z.array(documentUpdate).min(1).max(64).optional(),
  changes,
  phases: z
    .array(z.object({ name: text, criteria: z.array(text).min(1) }))
    .min(1)
    .max(64)
    .optional(),
  criteria: z.array(text).min(1).optional(),
  decision: text.optional(),
  pinDecision: z.boolean().optional(),
  skillInstructions: z.record(text, text).optional(),
  inspect: inspect.optional(),
  answers: z.array(answer).optional(),
  reviewWhenComplete: z.boolean().optional(),
  allowScopedRework: z.boolean().optional(),
  replacePending: z.boolean().optional(),
  jobs: z.array(job).max(64).default([]),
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
const checkResults = z.object({
  passed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
});
export type CheckResults = z.infer<typeof checkResults>;
export const report = z.object({
  changes,
  // Old sessions did not distinguish a valid response from success.
  outcome: outcome.optional(),
  summary: text,
  checks: checkResults.optional(),
  concerns: z.array(text).optional(),
  evidence: z.array(evidence),
});

// Notes alone do not contradict explicit completion. Legacy reports lack
// an outcome, so keep escalating their concerns as partial work.
export function reportOutcome({
  outcome,
  checks,
  concerns,
}: z.infer<typeof report>) {
  if (
    (!outcome || outcome === "completed") &&
    (checks?.failed || checks?.skipped || (!outcome && concerns?.length))
  )
    return "partial";
  return outcome;
}

// These prefixes also identify structured updates in saved conversations.
export const updatePrefix = {
  question: "Worker question ",
  dependencies: "Prerequisites failed. Replan these unscheduled tasks: ",
  rework:
    "Address these specific gaps, preserve valid work and rerun affected checks. ",
  stalled: "Still missing evidence. ",
};

const updates = z.array(
  z.union([
    z.string(),
    report.extend({
      // Full evidence only occurs on updates queued by earlier versions.
      evidence: z.array(evidence).optional(),
      evidenceIds: z.array(text).optional(),
      criterionIds: z.array(text).optional(),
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
  id: findingId.optional(),
  mechanism: text.optional(),
  // Missing or malformed routing hints still leave a useful manual finding.
  taskId: taskId.optional().catch(undefined),
  path: z.string().max(8000).optional().catch(undefined),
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
export const designAdvice = z.object({
  cause: text,
  alternatives: text,
  recommendation: text,
  checks: text,
});
const resolutions = z
  .array(
    z.object({
      id: findingId,
      evidenceId: z.string().regex(/^E[1-9]\d*$/),
      verification: text,
    }),
  )
  .optional();
export const verdict = z.discriminatedUnion("verdict", [
  z.object({
    verdict: z.literal("PASS"),
    resolutions,
    question: z.null().optional(),
    findings: z.array(satisfied).min(1),
  }),
  z.object({
    verdict: z.literal("REWORK"),
    findings: gaps,
    resolutions,
    question: z.null().optional(),
  }),
]);
export type Verdict = z.infer<typeof verdict>;
// The daemon attaches verified routing information. The input schema above
// strips any correction supplied by the planner.
export type Job = z.infer<typeof job> & {
  correction?: Extract<Verdict, { verdict: "REWORK" }>["findings"];
};
export type Plan = z.infer<typeof plan>;
export type Inspect = z.infer<typeof inspect>;
export type Evidence = z.infer<typeof evidence>;
