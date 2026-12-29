import assert from "node:assert/strict";
import { test } from "node:test";
import {
  setup,
  task,
  proof,
  pass,
  reject,
  regression,
  resolvedPass,
} from "./harness.ts";

const second = {
  ...proof,
  criterion: "proof",
  path: "proof.txt",
  check: "cat proof.txt",
};
const plan = {
  criteria: ["greeting", "proof"],
  phases: [
    { name: "Write", criteria: ["greeting"] },
    { name: "Document", criteria: ["proof"] },
  ],
};
const documented = { criterion: "proof", evidence: "proof.txt verified" };

test("a failed checkpoint survives restart, gates later work and requires a separate full integration review", async (t) => {
  const { tick, fake, goal, restart } = setup(t);
  await tick();
  fake.finish({ ...plan, jobs: [{ ...task, criteria: ["proof"] }] });
  await tick();
  assert.equal(fake.sent.at(-1)!.role, "coordinator");
  assert.equal(goal().attempts.length, 0);
  fake.finish({ ...plan, ready: true, evidence: [proof] });
  await tick();
  fake.finish(reject);
  await tick();
  restart();
  fake.finish({ ready: true, evidence: [{ ...proof, regression }] });
  await tick();
  fake.finish(resolvedPass("E2"));
  await tick();
  assert.match(fake.sent.at(-1)!.instruction, /Document/);
  fake.finish({ ready: true, evidence: [second] });
  await tick();
  const phase = fake.sent.at(-1)!;
  assert.doesNotMatch(phase.instruction, /hello.txt/);
  fake.finish({ verdict: "PASS", findings: [documented] });
  restart();
  await tick();
  const final = fake.sent.at(-1)!;
  assert.notEqual(final.agent, phase.agent);
  assert.equal(goal().status, "VERIFYING");
  assert.match(final.instruction, /hello.txt/);
  assert.match(final.instruction, /proof.txt/);
  fake.finish({ verdict: "PASS", findings: [...pass.findings, documented] });
  await tick();
  assert.equal(goal().status, "DONE");
});

test("an amendment invalidates phase progress and previous proof", async (t) => {
  const { tick, fake, goal } = setup(t);
  await tick();
  fake.finish({ ...plan, ready: true, evidence: [proof] });
  await tick();
  fake.finish(pass);
  await tick({ type: "amend", text: "Change the greeting" });
  assert.equal(goal().phases, undefined);
  fake.finish({ criteria: ["greeting"], ready: true });
  await tick();
  assert.doesNotMatch(fake.sent.at(-1)!.instruction, /hello.txt/);
});
