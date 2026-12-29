import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, task, proof, pass, reject, gap } from "./harness.ts";

const build = { ...task, taskId: "T1", criteria: [proof.criterion] };
const integration = {
  ...task,
  taskId: "T2",
  task: "integration",
  scope: "integration.txt",
  criteria: ["integration"],
  dependsOn: ["T1"],
};
const plan = {
  reviewWhenComplete: true,
  allowScopedRework: true,
  jobs: [build],
};
const completed = {
  outcome: "completed",
  summary: "Built greeting",
  checks: { passed: 1, failed: 0, skipped: 0 },
  evidence: [proof],
};
const rework = {
  ...reject,
  findings: [{ ...gap, taskId: build.taskId, path: proof.path }],
};

test("a changed checkout cannot make evidence from a rejected attempt qualify for PASS", async (t) => {
  const { fake, tick, restart, settle, goal } = setup(t);
  await tick();
  fake.finish(plan);
  await tick();
  fake.finish(completed);
  await settle();
  fake.finish(rework);
  await tick();
  assert.equal(fake.sent.at(-1)!.role, "worker");
  fake.view.tree = "changed";
  fake.finish({ ...completed, summary: "Changed the greeting", evidence: [] });
  await settle();
  restart();
  const review = fake.sent.at(-1)!;
  assert.equal(review.role, "verifier");
  assert.doesNotMatch(review.instruction, /cat hello.txt/);
  assert.equal(goal().evidence.length, 1);
  fake.finish(pass);
  await tick();
  assert.notEqual(goal().status, "DONE");
});

test("upstream rework requires replanning and invalidates checks of downstream tasks", async (t) => {
  const { fake, tick, restart, settle, goal } = setup(t);
  await tick();
  fake.finish({
    ...plan,
    criteria: ["greeting", "integration"],
    jobs: [build, integration],
  });
  await tick();
  fake.finish(completed);
  await tick();
  fake.finish({
    ...completed,
    summary: "Integration passed",
    evidence: [
      {
        ...proof,
        criterion: "integration",
        path: integration.scope,
        check: "integration tests passed before fix",
      },
    ],
  });
  await settle();
  assert.equal(fake.sent.at(-1)!.role, "verifier");
  fake.finish(rework);
  await tick();
  const escalation = fake.sent.at(-1)!;
  assert.equal(escalation.role, "coordinator");
  assert.ok(escalation.instruction.includes(gap.next_action));
  fake.finish({ jobs: [build] });
  await tick();
  fake.finish({ ...completed, evidence: [{ ...proof, revision: "r3" }] });
  await tick();
  restart();
  fake.finish({ ready: true });
  await settle();
  const review = fake.sent.at(-1)!;
  assert.equal(review.role, "verifier");
  assert.match(review.instruction, /r3/);
  assert.doesNotMatch(
    review.instruction,
    /integration tests passed before fix/,
  );
  fake.finish({
    ...pass,
    findings: [
      ...pass.findings,
      { criterion: "integration", evidence: "Earlier test run" },
    ],
  });
  await tick();
  assert.notEqual(goal().status, "DONE");
});
