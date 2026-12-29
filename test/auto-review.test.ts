import assert from "node:assert/strict";
import { test } from "node:test";
import {
  setup,
  task,
  proof,
  gap,
  resolvedPass,
  regression,
  reject,
} from "./harness.ts";

const job = { ...task, taskId: "T1", criteria: [proof.criterion] };
const plan = { reviewWhenComplete: true, allowScopedRework: true, jobs: [job] };
const completed = {
  outcome: "completed",
  summary: "Greeting saved",
  checks: { passed: 1, failed: 0, skipped: 0 },
  evidence: [proof],
};
const updated = {
  ...completed,
  evidence: [{ ...proof, regression, revision: "r3" }],
};
const finding = { ...gap, taskId: job.taskId, path: proof.path };
const rework = { ...reject, findings: [finding] };

test("authorized scoped rework goes to the owner and requires a fresh verifier without coordinator round trips", async (t) => {
  const { fake, tick, settle, restart, goal } = setup(t);
  await tick();
  fake.finish(plan);
  await tick();
  const worker = fake.sent.at(-1)!;
  fake.finish(completed);
  restart();
  await settle();
  const review = fake.sent.at(-1)!;
  assert.equal(review.role, "verifier");
  assert.match(review.instruction, /T1/);
  fake.finish(rework);
  restart();
  await tick();
  const fix = fake.sent.at(-1)!;
  assert.equal(fix.role, "worker");
  assert.equal(fix.agent, worker.agent);
  assert.ok(fix.instruction.includes(gap.next_action));
  assert.ok(fix.instruction.includes(task.scope));
  fake.finish(updated);
  await settle();
  const second = fake.sent.at(-1)!;
  assert.equal(second.role, "verifier");
  assert.notEqual(second.agent, review.agent);
  assert.match(second.instruction, /r3/);
  assert.notEqual(goal().status, "DONE");
  fake.finish(resolvedPass("E2"));
  await tick();
  assert.equal(goal().status, "DONE");
  assert.deepEqual(
    fake.sent.map((turn) => turn.role),
    ["coordinator", "worker", "verifier", "worker", "verifier"],
  );
});

for (const reason of ["no authorization", "partial result", "legacy report"]) {
  test(
    "automatic review defers to the coordinator for " + reason,
    async (t) => {
      const { fake, tick, settle, goal } = setup(t);
      await tick();
      fake.finish(reason === "no authorization" ? { jobs: [job] } : plan);
      await tick();
      const outcome =
        reason === "partial result"
          ? "partial"
          : reason === "legacy report"
            ? undefined
            : "completed";
      fake.finish({ ...completed, outcome });
      await settle();
      assert.equal(fake.sent.at(-1)!.role, "coordinator");
      assert.equal(goal().reviews.length, 0);
    },
  );
}

for (const reason of [
  "review only",
  "out-of-scope path",
  "unknown owner",
  "ambiguous owner",
]) {
  test(
    "rework escalates without starting another worker for " + reason,
    async (t) => {
      const { fake, tick, settle, goal } = setup(t);
      await tick();
      const ambiguous = reason === "ambiguous owner";
      const jobs = ambiguous
        ? [job, { ...job, taskId: "T2", task: "docs", scope: "docs.txt" }]
        : [job];
      fake.finish({
        ...plan,
        jobs,
        allowScopedRework: reason !== "review only",
      });
      await tick();
      fake.finish(completed, fake.sent[1]);
      if (ambiguous)
        fake.finish(
          { ...completed, evidence: [{ ...proof, path: "docs.txt" }] },
          fake.sent[2],
        );
      await settle();
      assert.equal(fake.sent.at(-1)!.role, "verifier");
      const issue = {
        ...finding,
        ...(reason === "out-of-scope path" && { path: "../private.txt" }),
        ...(reason === "unknown owner" && { taskId: "T9" }),
      };
      fake.finish({ ...reject, findings: [issue] });
      await tick();
      const escalation = fake.sent.at(-1)!;
      assert.equal(escalation.role, "coordinator");
      assert.ok(escalation.instruction.includes(gap.next_action));
      assert.equal(goal().attempts.length, jobs.length);
    },
  );
}

test("a repeated defect after a scoped repair escalates even with changed evidence", async (t) => {
  const { fake, tick, settle, restart, goal } = setup(t);
  await tick();
  fake.finish(plan);
  await tick();
  fake.finish(completed);
  await settle();
  fake.finish(rework);
  await tick();
  assert.equal(fake.sent.at(-1)!.role, "worker");
  fake.finish(updated);
  await settle();
  assert.equal(fake.sent.at(-1)!.role, "verifier");
  restart();
  fake.finish(rework);
  await tick();
  assert.equal(fake.sent.at(-1)!.role, "coordinator");
  assert.equal(goal().attempts.length, 2);
});
