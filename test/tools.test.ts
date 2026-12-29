import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentToolContext } from "@getpaseo/plugin/server";
import { goalTools } from "../server/tools.ts";
import { setup, proof } from "./harness.ts";

test("detail pages reassemble without exposing another goal or a closed turn", async (t) => {
  const { engine, fake, goal, tick } = setup(t);
  goal().target.host = "local";
  await tick();
  const g = goal();
  const item = {
    ...proof,
    check: "🧪".repeat(3850),
    goalRevision: 1,
    id: "E1",
  };
  g.evidence.push(item);
  const tool = goalTools(engine(), g.id).find(
    (t) => t.name === "get_evidence",
  )!;
  const caller = {
    id: g.coordinator!,
    cwd: g.target.cwd,
    workspaceId: g.target.workspaceId!,
    metadata: { "ompaseo.goal": g.id, "ompaseo.role": "coordinator" },
  };
  const read = (agent = caller, offset = 0) =>
    tool.execute({ id: "E1", offset }, { agent } as unknown as AgentToolContext);
  const first = JSON.parse((await read()).text!);
  const second = JSON.parse((await read(caller, first.nextOffset)).text!);
  assert.deepEqual(JSON.parse(first.fragment + second.fragment), item);
  assert.ok((await read({ ...caller, id: "other" })).isError);
  assert.ok((await read({ ...caller, workspaceId: "other" })).isError);
  assert.equal(goal().lookups?.get_evidence, 2);
  fake.finish({ ready: true });
  await tick();
  assert.ok((await read()).isError);
});
