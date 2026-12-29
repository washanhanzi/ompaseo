import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, task, proof } from "./harness.ts";

test("large successful reports stay compact while the verifier receives every check intact", async (t) => {
  const { fake, tick, restart, goal } = setup(t);
  await tick();
  fake.finish({ jobs: [task] });
  await tick();
  const evidence = Array.from({ length: 20 }, (_, i) => ({
    ...proof,
    check: `run case ${i} with detail ${"long output ".repeat(400)}ok`,
  }));
  fake.finish({
    outcome: "completed",
    summary: "Greeting passed. " + "redundant detail ".repeat(400),
    evidence,
  });
  await tick();
  const update = fake.sent.at(-1)!;
  assert.equal(update.role, "coordinator");
  assert.match(update.instruction, /Greeting passed/);
  assert.ok(Buffer.byteLength(update.instruction) < 6000);
  assert.doesNotMatch(update.instruction, /long output/);
  restart();
  assert.deepEqual(
    JSON.parse(update.instruction)[0].evidenceIds,
    goal().evidence.map((e) => e.id),
  );
  fake.finish({ ready: true });
  await tick();
  const review = fake.sent.at(-1)!;
  assert.equal(review.role, "verifier");
  for (const item of evidence) assert.ok(review.instruction.includes(item.check));
});

test("worker references expand to selected criteria, decisions and skill instructions across restarts", async (t) => {
  const { fake, tick, restart, advance } = setup(t);
  await tick();
  const decision = "Retain the existing UTF-8 encoding.";
  fake.finish({
    criteria: ["greeting", "unrelated account check"],
    decision,
    wake: { reason: "CI", seconds: 1 },
  });
  await tick();
  restart();
  advance(1000);
  await tick();
  const skill = "Check the final newline with a byte comparison.";
  fake.finish({
    decision: "Unrelated migration strategy",
    skillInstructions: { bytes: skill, publish: "Other release procedure" },
    jobs: [
      { ...task, criteria: ["C1"], decisions: ["D1"], skillIds: ["bytes"] },
    ],
  });
  await tick();
  const worker = fake.sent.at(-1)!;
  assert.equal(worker.role, "worker");
  const assignment = JSON.parse(worker.instruction);
  assert.deepEqual(assignment.criteria, ["greeting"]);
  assert.ok(assignment.brief.includes(decision));
  assert.ok(assignment.skills.includes(skill));
  assert.doesNotMatch(
    worker.message!,
    /unrelated account|Unrelated migration|Other release/,
  );
});

test("unknown references reject the whole plan before launching even valid sibling jobs", async (t) => {
  const { fake, tick, settle } = setup(t);
  await tick();
  fake.finish({
    jobs: [task, { ...task, task: "other", scope: "other", criteria: ["C99"] }],
  });
  await settle();
  assert.equal(fake.sent.length, 2);
  const correction = fake.sent.at(-1)!;
  assert.equal(correction.role, "coordinator");
  assert.match(correction.instruction, /C99/);
});

test("an inspection request retrieves just the requested evidence on a remote coordinator", async (t) => {
  const { fake, tick, restart, settle, goal } = setup(t);
  await tick();
  fake.finish({ jobs: [task] });
  await tick();
  fake.finish({
    outcome: "completed",
    summary: "Passed",
    evidence: [proof, { ...proof, check: "extra unrelated check" }],
  });
  await tick();
  restart();
  fake.finish({ inspect: { tool: "get_evidence", id: "E1" } });
  await settle();
  const reply = fake.sent.at(-1)!;
  assert.equal(reply.role, "coordinator");
  assert.equal(reply.agent, fake.sent[0].agent);
  assert.ok(reply.instruction.includes(proof.check));
  assert.doesNotMatch(reply.instruction, /extra unrelated check/);
  assert.equal(goal().reviews.length, 0);
});

test("failed checks override a success claim and trigger an early coordinator update", async (t) => {
  const { fake, tick } = setup(t);
  await tick();
  fake.finish({ jobs: [task, { ...task, task: "proof", scope: "proof.txt" }] });
  await tick();
  fake.finish(
    {
      outcome: "completed",
      summary: "Done",
      checks: { passed: 1, failed: 1, skipped: 0 },
      evidence: [proof],
    },
    fake.sent[1],
  );
  await tick();
  const update = fake.sent.at(-1)!;
  assert.equal(update.role, "coordinator");
  const [report] = JSON.parse(update.instruction);
  assert.equal(report.outcome, "partial");
  assert.equal(report.checks.failed, 1);
});
