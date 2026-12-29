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

test("phase PASS rotates once across a dispatch crash and keeps earlier work behind page lookups", async (t) => {
  const { tick, fake, goal, restart } = setup(t);
  await tick();
  const first = fake.sent[0];
  const detail = "Private storage detail " + "a".repeat(20000);
  fake.finish({
    ...plan,
    documents: [
      { id: "PLAN.md", markdown: "Use the two-file design." },
      { id: "PHASE-1.md", markdown: detail },
      { id: "PHASE-2.md", markdown: "Use the portable API." },
    ],
    jobs: [{ ...task, criteria: ["greeting"] }],
    reviewWhenComplete: true,
  });
  await tick();
  fake.finish({
    outcome: "completed",
    summary: "Created a UTF-8 file",
    evidence: [proof],
  });
  await tick();
  fake.finish(pass);
  fake.crash = true;
  await assert.rejects(tick(), /crash/);
  restart();
  fake.crash = false;
  await tick();
  const next = fake.sent.at(-1)!;
  assert.equal(next.role, "coordinator");
  assert.notEqual(next.agent, first.agent);
  assert.equal(goal().turns.filter((turn) => turn.rotated).length, 1);
  assert.match(next.message!, /PHASE-2.md/);
  assert.doesNotMatch(
    next.message!,
    /Private storage detail|portable API|Created a UTF-8 file|cat hello.txt|two-file design/,
  );
  async function read(id: string, offset = 0) {
    fake.finish({ inspect: { tool: "get_document", id, offset } });
    await tick();
    const reply = fake.sent.at(-1)!;
    assert.equal(reply.agent, next.agent);
    return JSON.parse(reply.instruction);
  }
  const index = await read("PLAN.md");
  assert.match(index.markdown, /two-file design/);
  assert.match(index.markdown, /PASS · Write/);
  assert.doesNotMatch(index.markdown, /Private storage detail/);
  assert.match((await read("PHASE-2.md")).markdown, /Use the portable API/);
  let previous = "";
  for (;;) {
    const page = await read("PHASE-1.md", previous.length);
    previous += page.markdown;
    if (!page.nextOffset) break;
    assert.equal(page.nextOffset, previous.length);
  }
  assert.ok(previous.includes(detail));
  assert.match(previous, /Created a UTF-8 file/);
  assert.match(previous, /E1/);
});

test("integration can consult documents across restart and returns defects to a clean coordinator", async (t) => {
  const { tick, fake, goal, restart } = setup(t);
  await tick();
  fake.finish({
    ...plan,
    ready: true,
    evidence: [proof],
    documents: [{ id: "DESIGN.md", markdown: "Use LF everywhere." }],
  });
  await tick();
  fake.finish(pass);
  await tick();
  const lastPlanner = fake.sent.at(-1)!;
  fake.finish({ ready: true, evidence: [second] });
  await tick();
  fake.finish({ verdict: "PASS", findings: [documented] });
  await tick();
  const integration = fake.sent.at(-1)!;
  fake.finish({ inspect: { tool: "get_document", id: "DESIGN.md" } });
  await tick();
  const continuation = fake.sent.at(-1)!;
  assert.equal(continuation.agent, integration.agent);
  assert.match(continuation.message!, /Use LF everywhere/);
  assert.doesNotMatch(continuation.message!, /cat hello.txt/);
  restart();
  fake.finish(reject);
  await tick();
  const repair = fake.sent.at(-1)!;
  assert.equal(repair.role, "coordinator");
  assert.notEqual(repair.agent, lastPlanner.agent);
  assert.match(repair.message!, /Final integration/);
  assert.equal(goal().reviews.at(-1)!.verdict?.verdict, "REWORK");
});

test("a verifier reading documents cannot pass after the checkout changes", async (t) => {
  const { tick, fake, goal } = setup(t);
  await tick();
  fake.finish({ ready: true, evidence: [proof] });
  await tick();
  fake.finish({ inspect: { tool: "get_document", id: "PLAN.md" } });
  await tick();
  fake.view.tree = "changed";
  fake.finish(pass);
  await tick();
  assert.match(goal().reviews[0].invalid!, /changed/);
  assert.notEqual(goal().status, "DONE");
});
