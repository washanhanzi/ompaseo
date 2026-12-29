import type { PaseoAgent } from "@getpaseo/client";
import { z } from "zod";
import {
  providerModel,
  type AgentSelections,
  type Role,
} from "../shared/agents.ts";
import {
  text,
  type Evidence,
  type Job,
  type Verdict,
} from "../shared/messages.ts";

export {
  plan,
  report,
  verdict,
  type Evidence,
  type Job,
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
export type Attempt = Job & {
  id: string;
  agent: string;
  status:
    "queued" | "running" | "reported" | "failed" | "cancelled" | "unknown";
  result?: string;
  delivered?: boolean;
};
export type Snapshot = {
  key: string;
  revision: number;
  criteriaRevision: number;
  evidenceRevision: number;
  criteria: string[];
  evidence: Evidence[];
  tree: string;
};
export type Review = {
  id: string;
  snapshot: Snapshot;
  verdict?: Verdict;
  invalid?: string;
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
  id: string;
  agent: string;
  role: Role;
  host: string;
  first: boolean;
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
  // Older goals ran their coordinator separately, even with a target workspace ID.
  workspaceSource?:
    { kind: "directory"; path: string } | { kind: "worktree"; cwd: string };
  status: Status;
  revision: number;
  amendments: string[];
  criteriaRevision: number;
  criteria: string[];
  evidenceRevision: number;
  evidence: Evidence[];
  decisions: string[];
  coordinator?: string;
  attempts: Attempt[];
  turns: Turn[];
  reviews: Review[];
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
  pending: string[];
  reason: string;
  active: string[];
  permission?: boolean;
  stops: { host: string; agent: string }[];
};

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
    evidenceRevision: 0,
    evidence: [],
    decisions: [],
    attempts: [],
    turns: [],
    reviews: [],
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
  tree: string;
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
  | { type: "pause" | "resume" | "cancel" }
  | { type: "answer" | "amend"; text: string };
export type Event =
  | Control
  | { type: "observe"; now: number; view: Observation }
  | { type: "stop"; agent: string }
  | { type: "workspace"; id: string; cwd: string }
  | { type: "ack"; id: string; workspaceId?: string };
export type Effect =
  { type: "send"; turn: Turn } | { type: "stop"; host: string; agent: string };
