import {
  defineRpc,
  defineSettings,
  defineSubscription,
} from "@getpaseo/plugin";
import { z } from "zod";
import { agentSelections, providerModel } from "./agents.ts";

const text = z.string().trim().min(1).max(8000);
const path = z.string().min(1).max(8000);
const locationMode = z.enum(["directory", "worktree"]).default("directory");
const draft = z.object({
  request: z.string().max(8000).default(""),
  cwd: path.optional(),
  repositories: z.string().max(8000).optional(),
  mode: locationMode,
});
export type Draft = z.infer<typeof draft>;
export const goalDrafts = defineSettings({
  id: "goal-drafts",
  scope: "host",
  version: 1,
  schema: z.object({
    home: text.optional(),
    host: text.default("local"),
    drafts: z.record(z.string(), draft).default({}),
  }),
});
export type GoalDrafts = z.infer<typeof goalDrafts.schema>;
const card = z.object({
  id: text,
  name: text,
  request: text,
  status: text,
  target: text,
  project: path,
  workspace: z
    .object({ workspaceId: text, serverId: text.optional() })
    .optional(),
  reason: z.string(),
  active: z.array(z.string()),
  verdict: z.string(),
  evidenceCount: z.number().int().nonnegative(),
  revision: z.number().int().nonnegative(),
  health: z.object({
    phase: z.string().optional(),
    attempts: z.number(),
    reviews: z.number(),
    designs: z.number(),
    open: z.number(),
    recurring: z.number(),
    stalls: z.number(),
    findings: z.number(),
    repositories: z.number(),
    cancellation: z.number(),
    stopping: z.boolean(),
  }),
  turns: z.object({
    total: z.number(),
    coordinator: z.number(),
    worker: z.number(),
    verifier: z.number(),
  }),
});
const board = z.object({
  homes: z.array(
    z.object({
      name: text,
      coordinator: providerModel,
      worker: providerModel,
      verifier: providerModel,
    }),
  ),
  hosts: z.array(z.object({ host: text, label: text })),
  goals: z.array(card),
  historyPending: z.number().optional(),
  historyCount: z.number().int().nonnegative(),
});
export type Board = z.infer<typeof board>;
export const rolePreferences = defineSettings({
  id: "role-preferences",
  scope: "host",
  version: 1,
  schema: z.record(z.string(), agentSelections.partial()),
});
export const inbox = defineSubscription({
  name: "goals.inbox",
  input: z.object({}),
  event: board,
});
export const pageSize = 10;
const page = z.object({ offset: z.number().int().nonnegative() });
export const goalHistory = defineRpc({
  name: "goals.history",
  input: page,
  output: z.array(card),
});
export const goalEvidence = defineRpc({
  name: "goals.evidence",
  input: page.extend({ id: text, revision: z.number().int().nonnegative() }),
  output: z.array(z.string()),
});
export const goalDetails = defineRpc({
  name: "goals.details",
  input: page.extend({
    id: text,
    revision: z.number().int().nonnegative(),
    section: z.enum(["findings", "cancellation"]),
  }),
  output: z.array(z.string()),
});
export const directories = defineRpc({
  name: "goals.directories",
  input: z.object({ host: text, cwd: path.optional() }),
  output: z.object({
    cwd: path.nullable(),
    parent: path.nullable(),
    children: z.array(path),
    restriction: z.string().nullable(),
  }),
});
export const dispatch = defineRpc({
  name: "goals.dispatch",
  input: z.object({
    name: text,
    request: text,
    host: text,
    cwd: path,
    mode: locationMode,
    repositories: z.array(path).max(32).optional(),
    agents: agentSelections.optional(),
  }),
  output: text,
});
export const control = defineRpc({
  name: "goals.control",
  input: z.object({
    id: text,
    action: z.union([
      z.object({ type: z.enum(["pause", "resume", "cancel"]) }),
      z.object({ type: z.literal("amend"), text }),
    ]),
  }),
  output: z.boolean(),
});
