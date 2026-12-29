import {
  defineAgentTool,
  type PluginHookAgent,
  type PluginServerContext,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import type { Engine } from "./engine.ts";
import { agentTarget, type Goal } from "./model.ts";
import { lookup } from "./lookup.ts";

type Caller = Pick<PluginHookAgent, "id" | "cwd" | "workspaceId" | "metadata">;

// Metadata selects a candidate only. The daemon's own outbox determines identity,
// role and revision. Recheck at execution because sessions can outlive a goal.
export function managedTurn(g: Goal | undefined, agent: Caller) {
  if (
    !g ||
    g.id !== agent.metadata["ompaseo.goal"] ||
    ["CANCELLED", "PAUSED", "BLOCKED", "DONE"].includes(g.status)
  )
    return;
  const turn = g.turns.findLast(
    (t) => t.agent === agent.id && (t.phase === "sent" || t.phase === "queued"),
  );
  if (
    !turn ||
    turn.host !== "local" ||
    turn.revision !== g.revision ||
    turn.role !== agent.metadata["ompaseo.role"]
  )
    return;
  const target = agentTarget(g, turn.role);
  if (
    target.cwd !== agent.cwd ||
    (target.workspaceId && target.workspaceId !== agent.workspaceId)
  )
    return;
  return turn;
}

const reads = {
  get_task:
    "Read a task by T ID, including its most recent attempt and results.",
  get_evidence:
    "Read a complete claim by E ID. Check goalRevision before using it.",
  get_decision: "Read a decision by D ID.",
  get_review: "Read a verdict and findings by review ID.",
  list_tasks: "List tasks with status and revision.",
} as const;

export function goalTools(engine: Engine, goalId: string) {
  return (Object.keys(reads) as (keyof typeof reads)[]).map((tool) =>
    defineAgentTool({
      name: tool,
      description: reads[tool] + " Pass nextOffset as offset to continue.",
      input: z.object({
        id: z.string().max(80).optional(),
        offset: z.number().int().nonnegative().optional(),
      }),
      execute(input, { agent }) {
        const g = engine.goals.get(goalId);
        if (!g || managedTurn(g, agent)?.role !== "coordinator")
          return {
            isError: true,
            text: "No active coordinator turn for this goal.",
          };
        return { text: lookup(g, { tool, ...input }) };
      },
    }),
  );
}

export function registerTools(server: PluginServerContext, engine: Engine) {
  server.addHook("agent.open.before", async ({ request }) => {
    const id = request.metadata["ompaseo.goal"];
    if (
      typeof id !== "string" ||
      request.purpose === "history" ||
      !request.capabilities.tools
    )
      return;
    const g = engine.goals.get(id);
    if (
      !g ||
      g.coordinator !== request.agentId ||
      agentTarget(g, "coordinator").host !== "local"
    )
      return;
    const tools = goalTools(engine, id).filter(
      (t) => !request.capabilities.disabledTools.includes(t.name),
    );
    return { ...request, tools: [...request.tools, ...tools] };
  });
}
