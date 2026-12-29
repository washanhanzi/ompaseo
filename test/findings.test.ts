import assert from "node:assert/strict";
import { test } from "node:test";
import {
  setup,
  task,
  proof,
  gap,
  reject,
  regression,
  resolvedPass,
  pass,
} from "./harness.ts";
import { findingSummary } from "../server/findings.ts";

test("a disputed finding survives criteria replacement and requires linked, independently verified evidence", async (t) => {
  const { fake, tick, goal, restart, settle } = setup(t);
  await tick();
  fake.finish({ ready: true, evidence: [proof] });
  await tick();
  fake.finish(reject);
  await tick();
  fake.finish({ criteria: ["different"], ready: true });
  await tick();
  assert.deepEqual(goal().criteria, ["greeting"]);
  assert.match(fake.sent.at(-1)!.instruction, /Preserve criteria/);
  fake.finish({
    ready: true,
    evidence: [
      {
        ...proof,
        regression: {
          ...regression,
          dispute: "File exists at the specified revision",
        },
      },
    ],
  });
  await tick();
  restart();
  assert.equal(findingSummary(goal())[0].status, "DISPUTED");
  for (const invalid of [pass, resolvedPass("E1")]) {
    fake.finish(invalid);
    await settle();
    assert.equal(goal().status, "VERIFYING");
    assert.equal(goal().findings[0].verifiedBy, undefined);
  }
  fake.finish(resolvedPass("E2"));
  await tick();
  assert.equal(goal().status, "DONE");
  assert.equal(findingSummary(goal()).length, 0);
});

test("related counterexamples interrupt patching for an independent design review and survive restart", async (t) => {
  const { fake, tick, goal, restart } = setup(t);
  await tick();
  fake.finish({ ready: true, evidence: [proof] });
  await tick();
  const mechanism = "greeting writer";
  fake.finish({ ...reject, findings: [{ ...gap, mechanism }] });
  await tick();
  fake.finish({ jobs: [{ ...task, findingIds: ["F1"] }] });
  await tick();
  assert.match(fake.sent.at(-1)!.instruction, /missing/);
  fake.finish({ summary: "fixed", evidence: [{ ...proof, regression }] });
  await tick();
  fake.finish({ ready: true });
  await tick();
  fake.finish({
    ...reject,
    findings: [{ ...gap, mechanism, gap: "extra newline" }],
  });
  await tick();
  const design = fake.sent.at(-1)!;
  assert.equal(design.role, "verifier");
  assert.match(design.message!, /design review/);
  restart();
  fake.finish({
    cause: "shared formatter",
    alternatives: "dedicated writer",
    recommendation: "write exact bytes",
    checks: "verify newline",
  });
  await tick();
  assert.equal(fake.sent.at(-1)!.role, "coordinator");
  assert.match(fake.sent.at(-1)!.instruction, /write exact bytes/);
  assert.equal(goal().findings[0].attempts.length, 1);
  assert.equal(findingSummary(goal()).length, 2);
});

test("a reopened defect cannot reuse regression proof from a rejected correction", async (t) => {
  const { fake, tick, goal, settle } = setup(t);
  await tick();
  fake.finish({ ready: true });
  await tick();
  fake.finish(reject);
  await tick();
  fake.finish({ ready: true, evidence: [{ ...proof, regression }] });
  await tick();
  fake.finish({
    ...reject,
    findings: [{ ...gap, id: "F1", gap: "still absent" }],
  });
  await tick();
  assert.equal(findingSummary(goal())[0].status, "REOPENED");
  assert.equal(goal().findings[0].original.gap, "missing");
  fake.finish({ ready: true, evidence: [proof] });
  await tick();
  fake.finish(resolvedPass("E1"));
  await settle();
  assert.notEqual(goal().status, "DONE");
  fake.finish(reject);
  await tick();
  assert.match(fake.sent.at(-1)!.message!, /design review/);
});

test("replacing one task's proof during another correction reopens the verified finding", async (t) => {
  const { tick, goal, fake, restart } = setup(t);
  const worker = { ...task, taskId: "T1", criteria: ["greeting"] };
  const complete = {
    summary: "written",
    outcome: "completed",
    evidence: [{ ...proof, regression }],
  };
  await tick();
  fake.finish({ ready: true });
  await tick();
  fake.finish(reject);
  await tick();
  fake.finish({
    jobs: [{ ...worker, findingIds: ["F1"] }],
    reviewWhenComplete: true,
  });
  await tick();
  fake.finish(complete);
  await tick();
  fake.finish({
    ...reject,
    resolutions: resolvedPass("E1").resolutions,
    findings: [{ ...gap, gap: "wrong newline" }],
  });
  await tick();
  assert.deepEqual(
    findingSummary(goal()).map((f) => f.id),
    ["F2"],
  );
  restart();
  fake.finish({
    jobs: [{ ...worker, findingIds: ["F2"] }],
    reviewWhenComplete: true,
  });
  await tick();
  fake.finish({
    ...complete,
    evidence: [{ ...proof, regression: { ...regression, findingId: "F2" } }],
  });
  await tick();
  assert.equal(
    findingSummary(goal()).find((f) => f.id === "F1")?.status,
    "REOPENED",
  );
  fake.finish({
    ...pass,
    resolutions: [
      { id: "F2", evidenceId: "E2", verification: "newline confirmed" },
    ],
  });
  await tick();
  assert.notEqual(goal().status, "DONE");
});
