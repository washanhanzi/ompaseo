import { test } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../server/engine.ts";
import { setup, task, proof, pass } from "./harness.ts";

test("a worker blocker wakes the coordinator while other workers are still busy", async (t) => {
  const { fake, tick, restart } = setup(t);
  await tick();
  fake.finish({ jobs: [task, { ...task, task: "inspect", scope: "docs" }] });
  await tick();
  fake.finish(
    { outcome: "blocked", summary: "Need the signing key", evidence: [] },
    fake.sent[1],
  );
  restart();
  await tick();
  const update = fake.sent.at(-1)!;
  assert.equal(update.role, "coordinator");
  assert.match(update.instruction, /blocked/);
  assert.match(update.instruction, /Need the signing key/);
});

test("a late worker report is retained but cannot satisfy a revised goal even when the criterion text matches", async (t) => {
  const { fake, tick, restart, goal } = setup(t);
  await tick();
  fake.finish({ jobs: [task] });
  await tick();
  const worker = fake.sent.at(-1)!;
  await tick({ type: "amend", text: "Use a different greeting" });
  fake.finish({ ready: true });
  await tick();
  restart();
  fake.finish(
    {
      outcome: "completed",
      summary: "old greeting",
      // Provenance comes from the dispatched turn, never from model output.
      evidence: [{ ...proof, goalRevision: goal().revision }],
    },
    worker,
  );
  await tick();
  if (fake.sent.at(-1)!.role === "coordinator") {
    fake.finish({ ready: true });
    await tick();
  }
  const review = fake.sent.at(-1)!;
  assert.equal(review.role, "verifier");
  assert.doesNotMatch(review.instruction, /cat hello.txt/);
  restart();
  fake.finish(pass);
  await tick();
  assert.notEqual(goal().status, "DONE");
  assert.equal(goal().evidence[0].goalRevision, worker.revision);
});

test("task retries preserve history without counting duplicate proof as progress", async (t) => {
  const { fake, tick, restart, goal } = setup(t);
  await tick();
  fake.finish({ jobs: [task] });
  await tick();
  const first = goal().attempts[0];
  fake.finish({
    outcome: "partial",
    summary: "Needs review",
    evidence: [proof],
  });
  await tick();
  const revision = goal().evidenceRevision;
  const original = goal().evidence[0];
  restart();
  fake.finish({ jobs: [{ ...task, taskId: first.taskId }] });
  await tick();
  fake.finish({
    outcome: "completed",
    summary: "Rechecked",
    evidence: [proof],
  });
  await tick();
  restart();
  const g = goal();
  assert.equal(g.tasks.length, 1);
  assert.equal(g.attempts.length, 2);
  assert.notEqual(first.id, g.attempts[1].id);
  assert.deepEqual(g.tasks[0].attempts, [first.id, g.attempts[1].id]);
  assert.equal(g.evidenceRevision, revision);
  assert.equal(g.evidence[0].id, original.id);
  assert.equal(g.evidence[0].attemptId, first.id);
});

test("revalidating identical proof after an amendment can satisfy the new review", async (t) => {
  const { fake, tick, restart, goal } = setup(t);
  await tick();
  fake.finish({ evidence: [proof], ready: true });
  await tick();
  const original = goal().evidence[0];
  await tick({ type: "amend", text: "Confirm the greeting is still present" });
  fake.finish({ evidence: [proof], ready: true });
  await tick();
  restart();
  fake.finish(pass);
  await tick();
  assert.equal(goal().status, "DONE");
  const current = goal().reviews.at(-1)!.snapshot.evidence;
  assert.equal(current.length, 1);
  assert.notEqual(current[0].id, original.id);
  assert.equal(current[0].goalRevision, goal().revision);
});

test("restarting a legacy review cannot promote evidence of unknown age after an amendment", async (t) => {
  const { fake, tick, restart, goal } = setup(t);
  await tick({ type: "amend", text: "Change the greeting" });
  fake.finish({ evidence: [proof], ready: true });
  await tick();
  assert.equal(goal().status, "VERIFYING");

  // Pre-index goal files carried unversioned evidence even in frozen reviews.
  const legacy = structuredClone(goal());
  Object.assign(legacy, {
    tasks: undefined,
    criterionIndex: undefined,
    evidence: [proof],
  });
  Object.assign(legacy.reviews[0].snapshot, { evidence: [proof] });
  new Store(legacy.config.home).save(legacy);
  restart();
  fake.finish(pass);
  await tick();
  assert.notEqual(goal().status, "DONE");
});
