import assert from "node:assert/strict";
import { test } from "node:test";
import { setup, task, proof } from "./harness.ts";

const job = (taskId: string, dependsOn: string[] = []) => ({
  ...task,
  taskId,
  task: "build " + taskId,
  scope: taskId + ".txt",
  dependsOn,
});
const completed = (summary: string) => ({
  summary,
  outcome: "completed",
  checks: { passed: 1, skipped: 0, failed: 0 },
  evidence: [proof],
});

test("a diamond resumes after restart and releases the join only with its direct prerequisites' summaries", async (t) => {
  const { fake, tick, restart, settle } = setup(t);
  await tick();
  fake.finish({
    reviewWhenComplete: true,
    jobs: [
      job("T4", ["T2", "T3"]),
      job("T2", ["T1"]),
      job("T1"),
      job("T3", ["T1"]),
    ],
  });
  await tick();
  assert.equal(fake.sent.length, 2);
  assert.equal(JSON.parse(fake.sent[1].instruction).taskId, "T1");
  fake.finish(completed("Root contract"));
  restart();
  await Promise.all([tick(), tick()]);
  const branches = fake.sent.slice(2);
  assert.deepEqual(
    branches.map((x) => JSON.parse(x.instruction).taskId).sort(),
    ["T2", "T3"],
  );
  for (const branch of branches)
    assert.match(branch.instruction, /Root contract/);
  fake.finish(completed("Left branch"), branches[0]);
  await tick();
  restart();
  await settle();
  assert.equal(fake.sent.length, 4);
  fake.finish(completed("Right branch"), branches[1]);
  await tick();
  const joined = fake.sent.at(-1)!;
  assert.equal(JSON.parse(joined.instruction).taskId, "T4");
  assert.match(joined.instruction, /Left branch/);
  assert.match(joined.instruction, /Right branch/);
  assert.doesNotMatch(joined.instruction, /Root contract|cat hello.txt/);
  fake.finish(completed("Integrated"));
  await settle();
  assert.deepEqual(
    fake.sent.map((x) => x.role),
    ["coordinator", "worker", "worker", "worker", "worker", "verifier"],
  );
});

for (const reason of ["cycle", "unknown dependency"]) {
  test(
    "rejects the full plan before dispatch for dependency error in " + reason,
    async (t) => {
      const { fake, tick, settle, goal } = setup(t);
      await tick();
      fake.finish({
        decision: "This plan should never land",
        jobs: [
          job("T1"),
          job("T2", ["T3"]),
          job("T3", [reason === "cycle" ? "T2" : "T99"]),
        ],
      });
      await settle();
      assert.equal(goal().attempts.length, 0);
      assert.equal(goal().decisions.length, 0);
      assert.equal(fake.sent.at(-1)!.role, "coordinator");
      assert.match(
        fake.sent.at(-1)!.instruction,
        reason === "cycle" ? /cycle|cyclic/i : /T99/,
      );
    },
  );
}

test("a partial prerequisite escalates without unblocking dependents or yielding a premature review", async (t) => {
  const { fake, tick, restart, settle, goal } = setup(t);
  await tick();
  fake.finish({
    reviewWhenComplete: true,
    jobs: [job("T1"), job("T2", ["T1"])],
  });
  await tick();
  fake.finish({ ...completed("Contract unresolved"), outcome: "partial" });
  await tick();
  restart();
  await settle();
  assert.equal(goal().attempts.length, 1);
  assert.equal(fake.sent.at(-1)!.role, "coordinator");
  assert.match(fake.sent.at(-1)!.instruction, /Contract unresolved/);
  assert.equal(goal().reviews.length, 0);
});

test("overlapping paths serialize while disjoint tasks fill only the configured slots", async (t) => {
  const { fake, tick, restart, goal } = setup(t);
  goal().config.maxWorkers = 2;
  await tick();
  fake.finish({
    jobs: [
      { ...job("T1"), scope: "src/api" },
      { ...job("T2"), scope: "src/api/routes.ts" },
      job("T3"),
      job("T4"),
    ],
  });
  await tick();
  const workers = () => fake.sent.filter((x) => x.role === "worker");
  const ids = () => workers().map((x) => JSON.parse(x.instruction).taskId);
  assert.deepEqual(ids(), ["T1", "T3"]);
  fake.finish(completed("Independent"), workers()[1]);
  restart();
  await tick();
  assert.deepEqual(ids(), ["T1", "T3", "T4"]);
  fake.finish(completed("Directory ready"), workers()[0]);
  await tick();
  assert.deepEqual(ids(), ["T1", "T3", "T4", "T2"]);
});

test("amending the goal discards unstarted work even after the old prerequisite reports success", async (t) => {
  const { fake, tick, restart, settle } = setup(t);
  await tick();
  fake.finish({ jobs: [job("T1"), job("T2", ["T1"])] });
  await tick();
  const original = fake.sent[1];
  await tick({ type: "amend", text: "Drop the dependent work" });
  restart();
  fake.finish(completed("Previous contract"), original);
  await settle();
  assert.equal(fake.sent.filter((x) => x.role === "worker").length, 1);
  assert.match(fake.sent.at(-1)!.instruction, /Drop the dependent work/);
});

test("an unstarted retry supersedes the previous successful result for downstream tasks", async (t) => {
  const { fake, tick, restart } = setup(t);
  await tick();
  fake.finish({ jobs: [job("T1")] });
  await tick();
  fake.finish(completed("Old contract"));
  await tick();
  fake.finish({ jobs: [job("T2", ["T1"]), job("T1")] });
  await tick();
  restart();
  await tick();
  assert.equal(fake.sent.filter((turn) => turn.role === "worker").length, 2);
  assert.equal(JSON.parse(fake.sent.at(-1)!.instruction).taskId, "T1");
  fake.finish(completed("New contract"));
  await tick();
  const downstream = fake.sent.at(-1)!;
  assert.equal(JSON.parse(downstream.instruction).taskId, "T2");
  assert.match(downstream.instruction, /New contract/);
  assert.doesNotMatch(downstream.instruction, /Old contract/);
});

test("notes on successful work survive restart without discarding the coordinator's dependent jobs", async (t) => {
  const { fake, tick, restart, goal } = setup(t);
  await tick();
  fake.finish({
    reviewWhenComplete: true,
    jobs: [job("T1"), job("T2", ["T1"]), job("T3", ["T2"])],
  });
  await tick();
  for (const id of ["T1", "T2", "T3"]) {
    const worker = fake.sent.at(-1)!;
    assert.equal(worker.role, "worker");
    assert.equal(JSON.parse(worker.instruction).taskId, id);
    fake.finish({
      ...completed(id + " passed"),
      concerns: ["Existing warning in " + id],
    });
    await tick();
    restart();
  }
  const update = fake.sent.at(-1)!;
  assert.deepEqual(
    fake.sent.map((t) => t.role),
    ["coordinator", "worker", "worker", "worker", "coordinator"],
  );
  for (const id of ["T1", "T2", "T3"])
    assert.ok(update.instruction.includes("Existing warning in " + id));
  assert.equal(goal().reviews.length, 0);
  fake.finish({ ready: true });
  await tick();
  assert.equal(fake.sent.at(-1)!.role, "verifier");
});

for (const check of ["failed", "skipped"]) {
  test(
    "a " +
      check +
      " check blocks dependent jobs even if the worker claims completion",
    async (t) => {
      const { fake, tick, goal } = setup(t);
      await tick();
      fake.finish({ jobs: [job("T1"), job("T2", ["T1"])] });
      await tick();
      const report = completed("Build finished");
      fake.finish({ ...report, checks: { ...report.checks, [check]: 1 } });
      await tick();
      assert.equal(goal().attempts.length, 1);
      assert.equal(fake.sent.at(-1)!.role, "coordinator");
      assert.equal(goal().tasks[0].status, "partial");
    },
  );
}
