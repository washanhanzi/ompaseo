import { defineRpc, defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { agentSelections, providerModel } from "./agents.ts";

const text = z.string().trim().min(1).max(8000);
const path = z.string().min(1).max(8000);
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
  evidence: z.array(z.string()),
  permission: z.boolean(),
  remaining: z.number(),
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
    mode: z.enum(["directory", "worktree"]).default("directory"),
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
      z.object({ type: z.enum(["amend", "answer"]), text }),
    ]),
  }),
  output: z.boolean(),
});
