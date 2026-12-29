import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, task, proof, pass } from "./harness.ts";

test("normal reports and settlement avoid checkout scans, but changed files invalidate PASS", async (t) => {
  const { fake, tick, goal, advance } = setup(t);
  let scans = 0;
  fake.observe = async () => ({
    ...structuredClone(fake.view),
    tree: async () => String(++scans),
  });
  await tick();
  fake.finish({ jobs: [task] });
  await tick();
  fake.finish({ summary: "built", evidence: [proof] });
  await tick();
  assert.equal(fake.sent.at(-1)?.role, "coordinator");
  fake.finish();
  await tick();
  assert.equal(scans, 0);
  advance(11);
  await tick();
  assert.equal(goal().reviews[0].snapshot.tree, "1");
  assert.equal(goal().evidence.length, 1);
  fake.finish(pass);
  await tick();
  assert.equal(scans, 2);
  assert.ok(goal().reviews[0].invalid);
  assert.notEqual(goal().status, "DONE");
});

test("a failed checkout scan cannot persist provisional work or consume a verdict", async (t) => {
  const { fake, tick, goal, restart } = setup(t);
  let unavailable = true;
  fake.observe = async () => ({
    ...structuredClone(fake.view),
    tree: async () => {
      if (unavailable) throw Error("checkout unavailable");
      return "verified";
    },
  });
  await tick();
  fake.finish({ ready: true, evidence: [proof] });
  await tick();
  assert.match(goal().reason, /checkout unavailable/);
  assert.equal(goal().evidence.length, 0);
  restart();
  unavailable = false;
  await tick();
  assert.equal(goal().evidence.length, 1);
  fake.finish(pass);
  unavailable = true;
  await tick();
  assert.equal(goal().status, "VERIFYING");
  unavailable = false;
  await tick();
  assert.equal(goal().status, "DONE");
});

test("pause during a checkout scan prevents dispatch of a provisional review", async (t) => {
  const { fake, tick, goal } = setup(t);
  const scanning = Promise.withResolvers<void>();
  const digest = Promise.withResolvers<string>();
  fake.observe = async () => ({
    ...structuredClone(fake.view),
    tree: () => {
      scanning.resolve();
      return digest.promise;
    },
  });
  await tick();
  fake.finish({ ready: true, evidence: [proof] });
  const poll = tick();
  await scanning.promise;
  const pause = tick({ type: "pause" });
  digest.resolve("frozen");
  await Promise.all([pause, poll]);
  assert.equal(goal().status, "PAUSED");
  assert.equal(goal().reviews.length, 0);
  assert.equal(fake.sent.length, 1);
});
