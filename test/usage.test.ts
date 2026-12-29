import assert from "node:assert/strict";
import { test } from "node:test";
import { usageReport } from "../server/usage.ts";
import {
  gap,
  resolvedPass,
  regression,
  proof,
  reject,
  setup,
  task,
} from "./harness.ts";

const complete = {
  outcome: "completed",
  summary: "Checked bytes",
  evidence: [proof],
};

test("usage separates answer continuations, partial telemetry and coordinator occupancy across rotation", async (t) => {
  const { fake, goal, tick, restart } = setup(t);
  const finish = (
    out: unknown,
    used: number,
    max: number,
    responseBytes?: number,
  ) => {
    fake.finish(out);
    fake.view.agents[fake.sent.at(-1)!.id].receipt = {
      startedAt: "2026-01-01T00:00:00Z",
      lastActivityAt: "2026-01-01T00:00:01Z",
      toolCalls: 0,
      responseBytes,
      lastUsage: {
        inputTokens: 500000,
        contextWindowUsedTokens: used,
        contextWindowMaxTokens: max,
      },
    };
  };
  await tick();
  finish({ jobs: [task] }, 7500, 10000, 120);
  await tick();
  finish({ question: "Which encoding?" }, 12000, 100000, 2300);
  await tick();
  finish({ answers: [{ questionId: "Q1", answer: "UTF-8" }] }, 9000, 20000, 0);
  await tick();
  fake.finish(complete);
  await tick();
  fake.finish({ inspect: { tool: "get_evidence", id: "E1" } });
  await tick();
  restart();
  const { summary } = usageReport(goal());
  assert.equal(summary.coordinator.rotations, 1);
  assert.equal(summary.coordinator.wakeReasons.worker_question, 1);
  assert.equal(summary.coordinator.peakContextTokens, 9000);
  assert.equal(summary.coordinator.peakContextFraction, 0.75);
  assert.deepEqual(summary.coordinator.responseBytes, {
    total: 120,
    samples: 2,
  });
  assert.deepEqual(summary.coordinator.promptBytes, {
    total: fake.sent
      .filter((t) => t.role === "coordinator")
      .reduce((bytes, t) => bytes + Buffer.byteLength(t.message!), 0),
    samples: 4,
  });
  assert.equal(summary.workers.retries, 0);
  assert.equal(summary.workers.reusedContinuations, 1);
  assert.equal(summary.questions.byTask.T1, 1);
  assert.equal(summary.lookups?.get_evidence, 1);
  assert.equal(summary.verifiedMs, undefined);
});

for (const manual of [false, true]) {
  test(
    manual
      ? "a later manual fix does not count as a successful automatic repair"
      : "an invalid verifier response cannot consume the pending repair attribution",
    async (t) => {
      const { fake, tick, restart, goal, advance } = setup(t);
      const job = { ...task, taskId: "T1", criteria: [proof.criterion] };
      const rework = {
        ...reject,
        findings: [{ ...gap, taskId: "T1", path: task.scope }],
      };
      await tick();
      fake.finish({
        jobs: [job],
        reviewWhenComplete: true,
        allowScopedRework: true,
      });
      await tick();
      fake.finish(complete);
      await tick();
      fake.finish(rework);
      await tick();
      fake.finish({
        ...complete,
        evidence: [{ ...proof, regression, revision: "r3" }],
      });
      await tick();
      fake.finish(manual ? rework : undefined);
      await tick();
      restart();
      advance(100);
      if (manual) {
        fake.finish({
          jobs: [{ ...job, fresh: true }],
          reviewWhenComplete: true,
        });
        await tick();
        fake.finish({
          ...complete,
          evidence: [{ ...proof, regression, revision: "r4" }],
        });
      }
      await tick();
      assert.equal(fake.sent.at(-1)?.role, "verifier");
      fake.finish(resolvedPass(manual ? "E3" : "E2"));
      await tick();
      restart();
      const { summary } = usageReport(goal());
      assert.equal(summary.verifiedMs, 100);
      assert.deepEqual(summary.automaticRepairs, {
        scheduled: 1,
        reviewed: 1,
        passed: manual ? 0 : 1,
      });
      assert.equal(summary.rework, manual ? 2 : 1);
      assert.equal(summary.workers.retries, manual ? 2 : 1);
      assert.equal(summary.workers.reusedRetries, 1);
      assert.equal(summary.workers.sessions, manual ? 2 : 1);
    },
  );
}
