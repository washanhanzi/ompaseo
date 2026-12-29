import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type {
  AgentToolContext,
  AgentToolDefinition,
  PluginServerContext,
  PluginSessionOpenRequest,
} from "@getpaseo/plugin/server";
import { registerTools } from "../server/tools.ts";
import { setup, task } from "./harness.ts";

function context(agent: unknown) {
  return { agent } as AgentToolContext;
}

async function openWorker(t: TestContext) {
  const harness = setup(t);
  const { goal, fake, tick, engine } = harness;
  goal().target.host = "local";
  await tick();
  fake.finish({ jobs: [task] });
  await tick();
  const scheduled: string[] = [];
  type Open = (payload: {
    request: Partial<PluginSessionOpenRequest>;
  }) => Promise<{ tools: AgentToolDefinition[] } | undefined>;
  let open!: Open;
  registerTools(
    {
      addHook(name: string, fn: Open) {
        if (name === "agent.open.before") open = fn;
      },
    } as unknown as PluginServerContext,
    engine(),
    (id) => scheduled.push(id),
  );
  const caller = (role: "worker" | "coordinator") => ({
    id: role === "worker" ? fake.sent[1].agent : goal().coordinator!,
    metadata: { "ompaseo.role": role, "ompaseo.goal": goal().id },
    cwd: goal().target.cwd,
    workspaceId: goal().target.workspaceId!,
  });
  const tools = async (
    agent: ReturnType<typeof caller>,
    disabledTools: string[] = [],
  ) =>
    (
      await open({
        request: {
          ...agent,
          agentId: agent.id,
          purpose: "interactive",
          tools: [],
          capabilities: {
            tools: true,
            disabledTools,
            appendSystemPrompt: false,
            mcpServers: false,
          },
        },
      })
    )?.tools ?? [];
  const worker = caller("worker");
  const coordinator = caller("coordinator");
  return { ...harness, tools, worker, coordinator, scheduled };
}

test("a worker can report a blocker mid-turn and receive a durable coordinator decision", async (t) => {
  const { worker, coordinator, tools, goal, tick, fake, scheduled, restart } =
    await openWorker(t);
  const workerTools = await tools(worker);
  assert.ok(!workerTools.some((tool) => tool.name === "answer_question"));
  const blocker = workerTools.find((tool) => tool.name === "report_blocker")!;
  const request = await blocker.execute(
    { question: "Which locale?", blocking: false },
    context(worker),
  );
  const { questionId } = JSON.parse(request.text!);
  assert.equal(goal().questions[0].blocking, true);
  assert.deepEqual(scheduled, [goal().id]);
  assert.equal(fake.sent.length, 2);
  await tick();
  assert.match(fake.sent.at(-1)!.instruction, /Which locale/);
  const coordinatorTools = await tools(coordinator);
  assert.ok(!coordinatorTools.some((tool) => tool.name === "ask_coordinator"));
  const reply = coordinatorTools.find(
    (tool) => tool.name === "answer_question",
  )!;
  const input = { questionId, answer: "Use zh-TW." };
  const wrongRole = await reply.execute(input, context(worker));
  assert.ok(wrongRole.isError);
  await reply.execute(input, context(coordinator));
  restart();
  assert.equal(goal().questions[0].answer, input.answer);
  assert.deepEqual(scheduled, [goal().id, goal().id]);
});

test("disabled tools and forged or superseded sessions cannot open worker questions", async (t) => {
  const { worker, tools, goal, tick, scheduled } = await openWorker(t);
  const forged = { ...worker, id: "other" };
  assert.equal((await tools(forged)).length, 0);
  const scoped = await tools(worker, ["report_blocker"]);
  assert.ok(!scoped.some((tool) => tool.name === "report_blocker"));
  const ask = scoped.find((tool) => tool.name === "ask_coordinator")!;
  const submit = (agent: typeof worker) =>
    ask.execute({ question: "Which locale?", blocking: false }, context(agent));
  assert.ok((await submit(forged)).isError);
  await tick({ type: "amend", text: "Change the greeting" });
  assert.ok((await submit(worker)).isError);
  assert.equal(goal().questions.length, 0);
  assert.equal(scheduled.length, 0);
});
