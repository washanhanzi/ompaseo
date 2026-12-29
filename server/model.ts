import type { Repository } from "./repositories.ts";
import type { Changes } from "../shared/messages.ts";
import type { PaseoAgent } from "@getpaseo/client";
import { z } from "zod";
import {
  providerModel,
  type AgentSelections,
  type Role,
} from "../shared/agents.ts";
import {
  text,
  type designAdvice,
  type Answer,
  type Ask,
  type CheckResults,
  type Evidence,
  type Job,
  type Plan,
  type Updates,
  type Verdict,
  type WorkerOutcome,
} from "../shared/messages.ts";

export {
  plan,
  report,
  verdict,
  type Evidence,
  type Job,
  type Plan,
  type Verdict,
} from "../shared/messages.ts";

export const settings = z.object({
  name: text,
  home: text,
  coordinator: providerModel.default("codex/gpt-6.2-sol"),
  worker: providerModel.default("codex/gpt-6.2-sol"),
  verifier: providerModel.default("codex/gpt-6.2-sol"),
  settleMs: z.number().int().nonnegative().default(5000),
  silentMs: z.number().int().positive().default(1800000),
  maxWorkers: z.number().int().positive().max(64).default(8),
  designAfter: z.number().int().positive().optional(),
  maxStalls: z.number().int().positive().default(2),
});
export type Settings = z.infer<typeof settings>;
export type Status =
  | "QUEUED"
  | "RUNNING"
  | "WAITING"
  | "VERIFYING"
  | "BLOCKED"
  | "PAUSED"
  | "DONE"
  | "CANCELLED";
export type Target = {
  host: string;
  cwd: string;
  workspaceId?: string;
  workspaceName?: string;
};
export type PlannedJob = Job & { taskId: string };
export type Attempt = Job & {
  phaseIndex?: number;
  id: string;
  taskId: string;
  revision: number;
  turnIds: string[];
  agent: string;
  status:
    "queued" | "running" | "reported" | "failed" | "cancelled" | "unknown";
  result?: string;
  outcome?: WorkerOutcome;
  evidenceIds: string[];
  checkResults?: CheckResults;
  concerns?: string[];
};
export type Task = {
  id: string;
  task: string;
  owner: string;
  revision: number;
  attempts: string[];
  status: Attempt["status"] | WorkerOutcome | "waiting" | "stale" | "verified";
};
export type Question = Ask & {
  id: string;
  attemptId: string;
  taskId: string;
  turnId: string;
  revision: number;
  answer?: string;
  deliveryTurnId?: string;
  reminders?: number;
  invalid?: string;
};
export type IndexedEvidence = Evidence & {
  id: string;
  goalRevision: number;
  turnId?: string;
  taskId?: string;
  attemptId?: string;
};
export type Snapshot = {
  phase?: string;
  key: string;
  revision: number;
  criteriaRevision: number;
  evidenceRevision: number;
  criteria: string[];
  evidence: IndexedEvidence[];
  tree: string;
};
export type Gap = Extract<Verdict, { verdict: "REWORK" }>["findings"][number];
export type Finding = {
  id: string;
  revision: number;
  original: Gap;
  latest: Gap;
  reports: string[];
  attempts: string[];
  evidenceFloor: number;
  verifiedBy?: string;
  superseded?: boolean;
};
export type Review = {
  turnId?: string;
  design?: boolean;
  advice?: z.infer<typeof designAdvice>;
  id: string;
  snapshot: Snapshot;
  verdict?: Verdict;
  invalid?: string;
  automaticAttemptId?: string;
};
export type Receipt = {
  providerTurnId?: string;
  startedAt: string;
  lastActivityAt: string;
  toolCalls: number;
  responseBytes?: number;
  // Provider snapshots may be cumulative or refer to the last model call.
  lastUsage?: PaseoAgent["lastUsage"];
};
export type Turn = {
  changes?: Changes;
  id: string;
  attemptId?: string;
  agent: string;
  role: Role;
  host: string;
  first: boolean;
  rotated?: boolean;
  wakeReason?: string;
  instruction: string;
  revision: number;
  message?: string;
  queuedAt?: number;
  sentAt?: number;
  closedAt?: number;
  promptBytes?: number;
  receipt?: Receipt;
  failed?: boolean;
  phase: "queued" | "sent" | "ended" | "void";
  workspaceId?: string;
};
export type Goal = {
  id: string;
  request: string;
  config: Settings;
  agents?: AgentSelections;
  target: Target;
  repositories?: Repository[];
  cancellation?: string[];
  // Older goals ran their coordinator separately, even with a target workspace ID.
  workspaceSource?:
    { kind: "directory"; path: string } | { kind: "worktree"; cwd: string };
  status: Status;
  revision: number;
  amendments: string[];
  criteriaRevision: number;
  criteria: string[];
  criterionIndex: { id: string; text: string }[];
  evidenceRevision: number;
  evidence: IndexedEvidence[];
  decisions: string[];
  pinnedDecisions?: string[];
  lookups?: Record<string, number>;
  skillInstructions: Record<string, string>;
  questions: Question[];
  coordinator?: string;
  rotateCoordinator?: boolean;
  notes?: Record<string, string>;
  archivedDocuments?: Record<number, Record<string, string>>;
  backlog: PlannedJob[];
  tasks: Task[];
  attempts: Attempt[];
  turns: Turn[];
  reviews: Review[];
  findings: Finding[];
  designPending?: boolean;
  phases?: Plan["phases"];
  phaseIndex?: number;
  activeReview?: string;
  correction?: Snapshot;
  stalls: number;
  errors: number;
  createdAt?: number;
  history?: {
    at: number;
    event: Event["type"];
    status: Status;
    reason: string;
    revision: number;
    turns: number;
    evidence: number;
  }[];
  wake?: { reason: string; at: number };
  quietSince?: number;
  ready?: boolean;
  reviewWhenComplete?: boolean;
  allowScopedRework?: boolean;
  pending: Updates;
  reason: string;
  active: string[];
  permission?: boolean;
  stops: { host: string; agent: string }[];
};

export function currentEvidence(g: Goal) {
  const active = new Set(g.criteria);
  const attempts = new Map(g.attempts.map((a) => [a.id, a]));
  const current = new Set(
    g.tasks.flatMap((t) =>
      t.status === "stale"
        ? []
        : (attempts.get(t.attempts.at(-1)!)?.evidenceIds ?? []),
    ),
  );
  return g.evidence.filter(
    (e) =>
      e.goalRevision === g.revision &&
      active.has(e.criterion) &&
      (!e.taskId || current.has(e.id)),
  );
}

export function indexCriteria(g: Goal) {
  const known = new Set(g.criterionIndex.map((c) => c.text));
  for (const text of g.criteria)
    if (!known.has(text))
      g.criterionIndex.push({ id: "C" + (g.criterionIndex.length + 1), text });
}

export function nextTaskId(g: Goal) {
  let n = g.tasks.length + 1;
  while (g.tasks.some((t) => t.id === "T" + n)) n++;
  return "T" + n;
}

export function registerAttempt(g: Goal, attempt: Attempt) {
  let task = g.tasks.find((t) => t.id === attempt.taskId);
  if (!task) {
    task = {
      id: attempt.taskId,
      task: attempt.task,
      attempts: [],
      owner: attempt.agent,
      revision: attempt.revision,
      status: attempt.status,
    };
    g.tasks.push(task);
  }
  task.attempts.push(attempt.id);
  task.revision = attempt.revision;
  task.owner = attempt.agent;
  task.status = attempt.outcome ?? attempt.status;
}

// Upgrade old snapshots in memory. The next durable write saves the indexes.
export function normalizeGoal(g: Goal) {
  g.skillInstructions ??= {};
  g.backlog ??= [];
  g.questions ??= [];
  if (!g.findings) {
    g.findings = [];
    // Upgrade the last outstanding review without reviving resolved history.
    const review = g.reviews.findLast(
      (r) => !r.invalid && r.snapshot.revision === g.revision && r.verdict,
    );
    if (review?.verdict?.verdict === "REWORK") {
      for (const gap of review.verdict.findings) {
        gap.id = "F" + (g.findings.length + 1);
        g.findings.push({
          id: gap.id,
          revision: g.revision,
          original: gap,
          latest: gap,
          reports: [review.id],
          attempts: [],
          evidenceFloor: g.evidence.length,
        });
      }
    }
  }
  // A legacy non-permission block was waiting for a human decision.
  // Preserve its context and return it to the coordinator once.
  if (g.status === "BLOCKED" && !g.permission) {
    g.pending.push(
      "Resolve the previous dependency autonomously within existing authority. " +
        g.reason,
    );
    g.status = "RUNNING";
    g.reason = "Replanning dependency";
  }
  if (g.tasks) return g;
  g.tasks = [];
  g.criterionIndex = [];
  indexCriteria(g);
  const turns = new Map(g.turns.map((t) => [t.id, t]));
  for (const a of g.attempts) {
    const turn = turns.get(a.id);
    if (turn) turn.attemptId = a.id;
    a.taskId = g.tasks.find((t) => t.task === a.task)?.id ?? nextTaskId(g);
    a.revision = turn?.revision ?? 1;
    a.turnIds = [a.id];
    a.evidenceIds = [];
    registerAttempt(g, a);
  }
  // Legacy evidence lacks provenance. Never assume a check was repeated
  // after an amendment, even when the criterion wording stayed the same.
  g.evidence.forEach((e, i) => {
    e.id = "E" + (i + 1);
    e.goalRevision = 1;
  });
  return g;
}

export function agentTarget(g: Goal, role: Turn["role"]): Target {
  if (role === "coordinator" && !g.workspaceSource)
    return { host: "local", cwd: g.config.home };
  return g.target;
}

export function newGoal(
  id: string,
  request: string,
  config: Settings,
  target: Target,
  mode: "directory" | "worktree" = "directory",
  agents?: AgentSelections,
): Goal {
  return {
    id,
    request,
    config,
    agents,
    target,
    workspaceSource:
      mode === "worktree"
        ? { kind: mode, cwd: target.cwd }
        : { kind: mode, path: target.cwd },
    status: "QUEUED",
    revision: 1,
    amendments: [],
    criteriaRevision: 1,
    criteria: [request],
    criterionIndex: [{ id: "C1", text: request }],
    evidenceRevision: 0,
    evidence: [],
    decisions: [],
    skillInstructions: {},
    questions: [],
    backlog: [],
    tasks: [],
    attempts: [],
    turns: [],
    reviews: [],
    findings: [],
    stalls: 0,
    errors: 0,
    pending: ["Plan and begin this goal."],
    reason: "Queued",
    active: [],
    stops: [],
  };
}

// An omitted agent means confirmed absent. A failed host read must return unknown instead.
export type Observation = {
  unknown?: string;
  tree: string | (() => Promise<string>);
  agents: Record<
    string,
    {
      busy: boolean;
      delivered: boolean;
      workspaceId?: string;
      stopped?: boolean;
      failed?: boolean;
      output?: unknown;
      receipt?: Receipt;
    }
  >;
  active: string[];
  stalled?: string;
  permission?: string;
};
export type Control =
  { type: "pause" | "resume" | "cancel" } | { type: "amend"; text: string };
export type Event =
  | Control
  | { type: "ask"; turnId: string; input: Ask }
  | { type: "reply"; turnId: string; input: Answer }
  | { type: "observe"; now: number; view: Observation }
  | { type: "stop"; agent: string }
  | { type: "workspace"; id: string; cwd: string; repositories?: Repository[] }
  | { type: "ack"; id: string; workspaceId?: string };
export type Effect =
  | { type: "readTree"; read: () => Promise<string> }
  | { type: "send"; turn: Turn }
  | { type: "stop"; host: string; agent: string };
