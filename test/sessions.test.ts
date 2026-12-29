import assert from "node:assert/strict";
import { test } from "node:test";
import { proof, setup, task } from "./harness.ts";

const job = { ...task, taskId: "T1" };
const correction = { ...job, brief: "Add the missing trailing newline." };
const report = {
  outcome: "completed",
  summary: "Created greeting",
  evidence: [proof],
};

test("a correction reuses the same worker across restarts and attributes its result to a distinct attempt", async (t) => {
  const { fake, tick, restart, goal } = setup(t);
  await tick();
  fake.finish({ jobs: [job] });
  await tick();
  const original = fake.sent[1];
  fake.finish(report);
  await tick();
  restart();
  fake.finish({ jobs: [correction] });
  fake.crash = true;
  await assert.rejects(tick(), /crash/);
  fake.crash = false;
  restart();
  await Promise.all([tick(), tick()]);
  const workers = fake.sent.filter((turn) => turn.role === "worker");
  assert.equal(workers.length, 2);
  const resumed = workers[1];
  assert.equal(resumed.agent, original.agent);
  assert.equal(resumed.first, false);
  assert.ok(resumed.message!.includes(correction.brief));
  assert.notEqual(resumed.attemptId, original.attemptId);
  fake.finish({
    ...report,
    summary: "Corrected",
    evidence: [{ ...proof, revision: "r3" }],
  });
  await tick();
  restart();
  assert.deepEqual(
    goal().attempts.map((a) => a.result),
    [report.summary, "Corrected"],
  );
  assert.deepEqual(
    goal().evidence.map((e) => e.attemptId),
    [original.attemptId, resumed.attemptId],
  );
});

for (const reason of [
  "missing session",
  "changed scope",
  "high occupancy",
  "explicit fresh start",
]) {
  test("a correction starts a new session after " + reason, async (t) => {
    const { fake, tick, restart, goal } = setup(t);
    await tick();
    fake.finish({ jobs: [job] });
    await tick();
    const first = fake.sent[1];
    fake.finish(report);
    if (reason === "high occupancy")
      fake.view.agents[first.id].receipt = {
        toolCalls: 2,
        startedAt: "2026-01-01T00:00:00Z",
        lastActivityAt: "2026-01-01T00:00:10Z",
        lastUsage: {
          contextWindowUsedTokens: 85000,
          contextWindowMaxTokens: 100000,
        },
      };
    await tick();
    restart();
    if (reason === "missing session") delete fake.view.agents[first.agent];
    const followup = {
      ...correction,
      ...(reason === "changed scope" && { scope: "proof.txt" }),
      ...(reason === "explicit fresh start" && { fresh: true }),
    };
    fake.finish({ jobs: [followup] });
    await tick();
    const next = fake.sent.at(-1)!;
    assert.equal(next.role, "worker");
    assert.notEqual(next.agent, first.agent);
    assert.equal(next.first, true);
    assert.ok(next.message!.includes(followup.scope));
    assert.ok(next.message!.includes(followup.brief));
    assert.equal(goal().tasks.length, 1);
    assert.equal(goal().tasks[0].owner, next.agent);
  });
}

test("losing a worker after the second question restores its assignment and both answers", async (t) => {
  const { fake, tick, restart, goal } = setup(t);
  await tick();
  fake.finish({ jobs: [job] });
  await tick();
  const original = fake.sent[1];
  fake.finish({ question: "Which encoding?" });
  await tick();
  fake.finish({ answers: [{ questionId: "Q1", answer: "Use UTF-8." }] });
  await tick();
  fake.finish({ question: "Which line ending?" });
  await tick();
  delete fake.view.agents[original.agent];
  restart();
  fake.finish({ answers: [{ questionId: "Q2", answer: "Use LF." }] });
  await tick();
  const replacement = fake.sent.at(-1)!;
  assert.equal(replacement.role, "worker");
  assert.notEqual(replacement.agent, original.agent);
  assert.ok(replacement.message!.includes(job.brief));
  assert.match(replacement.message!, /Use UTF-8/);
  assert.match(replacement.message!, /Use LF/);
  fake.finish(report);
  await tick();
  assert.equal(goal().tasks[0].owner, replacement.agent);
  assert.equal(goal().evidence[0].turnId, replacement.id);
});

test("an undelivered retry keeps its outbox ID when the worker disappears before recovery", async (t) => {
  const { fake, tick, restart, goal } = setup(t);
  await tick();
  fake.finish({ jobs: [job] });
  await tick();
  const worker = fake.sent[1];
  fake.finish(report);
  await tick();
  fake.finish({ jobs: [correction] });
  const send = fake.send;
  fake.send = async () => {
    throw Error("offline before delivery");
  };
  await assert.rejects(tick(), /offline before delivery/);
  const pending = goal().turns.at(-1)!;
  assert.equal(pending.agent, worker.agent);
  fake.send = send;
  delete fake.view.agents[worker.agent];
  restart();
  await Promise.all([tick(), tick()]);
  const replacement = fake.sent.at(-1)!;
  assert.equal(replacement.id, pending.id);
  assert.equal(replacement.first, true);
  assert.notEqual(replacement.agent, worker.agent);
  assert.ok(replacement.message!.includes(correction.brief));
  assert.equal(goal().attempts.length, 2);
  assert.equal(goal().tasks[0].owner, replacement.agent);
  assert.equal(fake.sent.filter((turn) => turn.id === pending.id).length, 1);
});
