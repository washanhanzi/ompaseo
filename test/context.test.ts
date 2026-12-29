import assert from "node:assert/strict";
import { test } from "node:test";
import { readDocument } from "../server/documents.ts";
import { setup, task, proof } from "./harness.ts";

function receipt(used?: number) {
  return {
    startedAt: "2026-01-01T00:00:00Z",
    lastActivityAt: "2026-01-01T00:00:01Z",
    toolCalls: 1,
    lastUsage: {
      inputTokens: 500000,
      contextWindowMaxTokens: 100000,
      contextWindowUsedTokens: used,
    },
  };
}

test("at 70% occupancy a worker question rotates only the coordinator, preserving decisions and the requesting worker", async (t) => {
  const { fake, tick, restart, goal } = setup(t);
  await tick({ type: "amend", text: "Keep both platforms compatible." });
  const first = fake.sent[0];
  fake.finish({
    jobs: [task],
    decision: "Choose the portable implementation.",
  });
  fake.view.agents[first.id].receipt = receipt(70000);
  await tick();
  restart();
  await tick();
  assert.equal(fake.sent.length, 2);
  const worker = fake.sent[1];
  fake.finish({ question: "Which byte order?", blocking: true });
  fake.crash = true;
  await assert.rejects(tick(), /crash/);
  fake.crash = false;
  restart();
  await Promise.all([tick(), tick()]);
  assert.equal(fake.sent.length, 3);
  const next = fake.sent[2];
  assert.equal(next.role, "coordinator");
  assert.notEqual(next.agent, first.agent);
  assert.equal(goal().coordinator, next.agent);
  assert.match(next.message!, /PLAN.md/);
  assert.match(
    readDocument(goal(), "REQUEST.md")!,
    /Keep both platforms compatible/,
  );
  assert.match(
    readDocument(goal(), "DECISIONS.md")!,
    /Choose the portable implementation/,
  );
  assert.match(next.message!, /Which byte order/);
  assert.match(next.message!, /Q1/);
  fake.finish({
    answers: [{ questionId: "Q1", answer: "Use little endian." }],
  });
  await tick();
  const resumed = fake.sent.at(-1)!;
  assert.equal(resumed.agent, worker.agent);
  assert.match(resumed.message!, /Use little endian/);
});

test("large input counts without measured occupancy do not rotate a live coordinator", async (t) => {
  const { fake, tick, restart } = setup(t);
  await tick();
  const first = fake.sent[0];
  fake.finish({ jobs: [task] });
  fake.view.agents[first.id].receipt = receipt();
  await tick();
  restart();
  fake.finish({
    outcome: "completed",
    summary: "Greeting created",
    evidence: [proof],
  });
  await tick();
  const followup = fake.sent.at(-1)!;
  assert.equal(followup.role, "coordinator");
  assert.equal(followup.agent, first.agent);
});

test("a lost coordinator recovers the goal and pending decision without replaying full evidence or old assignments", async (t) => {
  const { fake, tick, restart, goal } = setup(t);
  goal().request = "Write a portable greeting.";
  await tick({ type: "amend", text: "Include an example." });
  const evidence = Array.from({ length: 180 }, (_, i) => ({
    ...proof,
    check: "Long test log " + i + "x".repeat(1200),
  }));
  fake.finish({
    criteria: ["greeting", "example"],
    decision: "Use plain text for both artifacts.",
    evidence,
    jobs: [{ ...task, brief: "Detailed assignment " + "abc".repeat(1800) }],
  });
  await tick();
  fake.finish({ question: "Where should the example go?" });
  await tick();
  const prior = fake.sent.at(-1)!;
  delete fake.view.agents[prior.agent];
  delete fake.view.agents[prior.id];
  restart();
  await tick();
  const restored = fake.sent.at(-1)!;
  assert.equal(restored.role, "coordinator");
  assert.notEqual(restored.agent, prior.agent);
  assert.ok(Buffer.byteLength(restored.message!) < 64000);
  assert.match(restored.message!, /STATUS.md/);
  const request = readDocument(goal(), "REQUEST.md")!;
  assert.match(request, /Write a portable greeting/);
  assert.match(request, /Include an example/);
  assert.match(
    readDocument(goal(), "DECISIONS.md")!,
    /Use plain text for both artifacts/,
  );
  assert.match(
    readDocument(goal(), "STATUS.md")!,
    /Where should the example go/,
  );
  assert.doesNotMatch(restored.message!, /Long test log|abcabcabcabcabcabc/);
  assert.equal(goal().evidence.length, evidence.length);
});

for (const blocked of [false, true]) {
  test(
    blocked
      ? "a large batch preserves the full blocker and concerns"
      : "a large successful batch stays compact and keeps every report available",
    async (t) => {
      const { fake, tick, goal, restart } = setup(t);
      goal().config.maxWorkers = 24;
      await tick();
      fake.finish({
        jobs: Array.from({ length: 24 }, (_, i) => ({
          ...task,
          task: "Task " + i,
          scope: "file-" + i + ".txt",
        })),
      });
      await tick();
      const workers = fake.sent.filter((turn) => turn.role === "worker");
      assert.equal(workers.length, 24);
      const detail = "結果".repeat(350);
      for (const [index, worker] of workers.entries()) {
        const exception = blocked && index === workers.length - 1;
        fake.finish(
          {
            outcome: exception ? "blocked" : "completed",
            summary: detail + (exception ? "Missing credentials" : "Complete"),
            concerns: exception ? ["Cannot verify signing"] : [],
            evidence: [{ ...proof, revision: "r" + index }],
          },
          worker,
        );
      }
      restart();
      await tick();
      const update = fake.sent.at(-1)!;
      assert.equal(update.role, "coordinator");
      if (blocked) {
        assert.match(update.instruction, /Missing credentials/);
        assert.match(update.instruction, /Cannot verify signing/);
      } else {
        assert.ok(Buffer.byteLength(update.instruction) <= 10000);
        assert.equal(
          goal().attempts.filter((a) => a.result === detail + "Complete")
            .length,
          workers.length,
        );
        assert.equal(goal().evidence.length, workers.length);
      }
    },
  );
}

test("a new session can retrieve an early pinned decision without replaying the decision history", async (t) => {
  const { fake, tick, restart, advance, goal } = setup(t);
  await tick();
  const wake = { reason: "check status", seconds: 1 };
  fake.finish({
    decision: "Preserve old client compatibility.",
    pinDecision: true,
    wake,
  });
  await tick();
  for (let i = 0; i < 11; i++) {
    advance(1000);
    await tick();
    fake.finish({ decision: "Routine progress " + i + "x".repeat(7000), wake });
    await tick();
  }
  restart();
  const prior = fake.sent.at(-1)!;
  delete fake.view.agents[prior.agent];
  await tick();
  const restored = fake.sent.at(-1)!;
  assert.notEqual(restored.agent, prior.agent);
  assert.ok(Buffer.byteLength(restored.message!) < 64000);
  assert.doesNotMatch(restored.message!, /Routine progress/);
  assert.match(readDocument(goal(), "PLAN.md")!, /Pinned decisions D1/);
  fake.finish({ inspect: { tool: "get_decision", id: "D1" } });
  await tick();
  assert.match(
    fake.sent.at(-1)!.instruction,
    /Preserve old client compatibility/,
  );
});

test("a durable rewind survives a send crash without clearing the next prompt or reusing stale occupancy", async (t) => {
  const { tick, fake, restart, goal } = setup(t);
  let resets = 0;
  Object.assign(fake, {
    async rewind() {
      resets++;
      return true;
    },
  });
  await tick();
  const first = fake.sent[0];
  fake.finish({ jobs: [task] });
  fake.view.agents[first.id].receipt = receipt(78000);
  await tick();
  fake.finish({ summary: "Finished", outcome: "completed", evidence: [proof] });
  fake.crash = true;
  await assert.rejects(tick(), /crash/);
  const next = fake.sent.at(-1)!;
  assert.equal(next.agent, first.agent);
  assert.match(next.message!, /Resume from PLAN.md/);
  assert.equal(goal().coordinator, first.agent);
  fake.crash = false;
  restart();
  await tick();
  assert.equal(fake.sent.length, 3);
  fake.finish({ inspect: { tool: "get_document", id: "PLAN.md" } });
  await tick();
  assert.equal(resets, 1);
  assert.equal(fake.sent.at(-1)!.agent, first.agent);
  assert.match(fake.sent.at(-1)!.instruction, /CRITERIA.md/);
});

test("a mid-phase reset saves the plan before trying rewind and falls back when the host rejects it", async (t) => {
  const { fake, tick, goal, restart } = setup(t);
  await tick();
  const original = fake.sent[0];
  let saved: string | undefined;
  Object.assign(fake, {
    async rewind() {
      restart();
      saved = readDocument(goal(), "PLAN.md");
      throw Error("unsupported host");
    },
  });
  fake.finish({
    resetContext: true,
    documents: [{ id: "PLAN.md", markdown: "Keep the binary format stable." }],
  });
  await tick();
  const next = fake.sent.at(-1)!;
  assert.match(saved!, /binary format/);
  assert.notEqual(next.agent, original.agent);
  assert.match(next.message!, /Resume from PLAN.md/);
  assert.doesNotMatch(next.message!, /binary format/);
  await tick();
  assert.equal(fake.sent.length, 2);
});

test("an amendment during rewind starts the empty session with current instructions", async (t) => {
  const { fake, tick } = setup(t);
  let amendment: Promise<void> | undefined;
  Object.assign(fake, {
    async rewind() {
      if (amendment) return false;
      amendment = tick({ type: "amend", text: "Use UTF-8 instead." });
      return true;
    },
  });
  await tick();
  fake.finish({ resetContext: true });
  await tick();
  await amendment;
  assert.equal(fake.sent.length, 2);
  assert.match(fake.sent[1].message!, /Resume from PLAN.md/);
  assert.match(fake.sent[1].message!, /Use UTF-8 instead/);
});
