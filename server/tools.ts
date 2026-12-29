import {
  defineAgentTool,
  type PluginHookAgent,
  type PluginServerContext,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import { ask, answer, type Ask, type Answer } from "../shared/messages.ts";
import type { Engine } from "./engine.ts";
import { agentTarget, type Goal } from "./model.ts";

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
  if (turn.role === "coordinator" && g.coordinator !== turn.agent) return;
  if (
    turn.role === "worker" &&
    !g.tasks.some(
      (task) =>
        task.owner === turn.agent && task.attempts.at(-1) === turn.attemptId,
    )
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
  get_document:
    "Read one goal Markdown page by filename, starting with PLAN.md.",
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
      async execute(input, { agent }) {
        const g = engine.goals.get(goalId);
        const turn = managedTurn(g, agent);
        if (!g || turn?.role !== "coordinator")
          return {
            isError: true,
            text: "No active coordinator turn for this goal.",
          };
        return {
          text: await engine.inspect(goalId, turn.id, { tool, ...input }),
        };
      },
    }),
  );
}

function questionTools(
  engine: Engine,
  goalId: string,
  role: "worker" | "coordinator",
  schedule: (id: string) => void,
) {
  async function post(
    agent: Caller,
    message: { type: "ask"; input: Ask } | { type: "reply"; input: Answer },
  ) {
    const turn = managedTurn(engine.goals.get(goalId), agent);
    if (!turn || turn.role !== role)
      return { isError: true, text: `No active ${role} turn for this goal.` };
    let question;
    try {
      // Do not wait for delivery or another model while executing a tool.
      question = await engine.message(goalId, { ...message, turnId: turn.id });
    } catch {
      return {
        isError: true,
        text: "Could not save this message. Check the question ID and active goal revision.",
      };
    }
    schedule(goalId);
    return { text: JSON.stringify({ questionId: question.id }) };
  }

  if (role === "coordinator")
    return [
      defineAgentTool({
        name: "answer_question",
        description: "Answer a pending worker question by its Q ID.",
        input: answer,
        execute: (input, { agent }) => post(agent, { type: "reply", input }),
      }),
    ];
  return [
    defineAgentTool({
      name: "ask_coordinator",
      description:
        "Ask for a decision about your task. End your turn if blocked, otherwise continue independent work.",
      input: ask,
      execute: (input, { agent }) => post(agent, { type: "ask", input }),
    }),
    defineAgentTool({
      name: "report_blocker",
      description:
        "Report a dependency preventing further work. State what is needed as a question and end your turn.",
      input: ask,
      execute: (input, { agent }) =>
        post(agent, { type: "ask", input: { ...input, blocking: true } }),
    }),
  ];
}

export function registerTools(
  server: PluginServerContext,
  engine: Engine,
  schedule: (id: string) => void,
) {
  server.addHook("agent.open.before", async ({ request }) => {
    const id = request.metadata["ompaseo.goal"];
    if (
      typeof id !== "string" ||
      request.purpose === "history" ||
      !request.capabilities.tools
    )
      return;
    const turn = managedTurn(engine.goals.get(id), {
      id: request.agentId,
      cwd: request.cwd,
      workspaceId: request.workspaceId,
      metadata: request.metadata,
    });
    if (!turn || turn.role === "verifier") return;
    const tools = [
      ...(turn.role === "coordinator" ? goalTools(engine, id) : []),
      ...questionTools(engine, id, turn.role, schedule),
    ].filter((tool) => !request.capabilities.disabledTools.includes(tool.name));
    return { ...request, tools: [...request.tools, ...tools] };
  });
}
