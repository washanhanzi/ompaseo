import assert from "node:assert/strict";
import { test } from "node:test";
import { pass, proof, setup, task } from "./harness.ts";

const question = {
  question: "Which line endings should I use?",
  context: "The examples disagree.",
  blocking: true,
};
const answer = { questionId: "Q1", answer: "Use LF throughout." };

test("a final JSON question resumes the same worker attempt exactly once after a lost delivery receipt", async (t) => {
  const { fake, tick, restart, goal } = setup(t);
  await tick();
  fake.finish({ jobs: [task] });
  await tick();
  const worker = fake.sent[1];
  fake.finish(question);
  restart();
  await tick();
  const wake = fake.sent.at(-1)!;
  assert.equal(wake.role, "coordinator");
  assert.match(wake.instruction, /Q1/);
  assert.ok(wake.instruction.includes(question.question));
  fake.finish({ answers: [answer] });
  fake.crash = true;
  await assert.rejects(tick(), /crash/);
  fake.crash = false;
  restart();
  await Promise.all([tick(), tick()]);
  const replies = fake.sent.filter((turn) => turn.role === "worker");
  assert.equal(replies.length, 2);
  const resumed = replies[1];
  assert.ok(resumed.message!.includes(answer.answer));
  assert.equal(resumed.agent, worker.agent);
  assert.notEqual(resumed.id, worker.id);
  assert.equal(resumed.first, false);
  assert.equal(goal().attempts.length, 1);
  assert.deepEqual(goal().attempts[0].turnIds, [worker.id, resumed.id]);
  fake.finish({
    outcome: "completed",
    summary: "LF verified",
    evidence: [proof],
  });
  await tick();
  fake.finish({ ready: true });
  await tick();
  fake.finish(pass);
  await tick();
  assert.equal(goal().status, "DONE");
  assert.equal(goal().evidence[0].turnId, resumed.id);
  assert.equal(goal().evidence[0].attemptId, worker.attemptId);
});

test("duplicate mid-turn questions wake once and a non-blocking answer waits for the worker's turn boundary", async (t) => {
  const { fake, tick, restart, engine, goal } = setup(t);
  await tick();
  fake.finish({ jobs: [task] });
  await tick();
  const worker = fake.sent[1];
  const ask = () =>
    engine().message("g", {
      type: "ask",
      turnId: worker.id,
      input: { ...question, blocking: false },
    });
  const [first, duplicate] = await Promise.all([ask(), ask()]);
  assert.equal(first.id, duplicate.id);
  restart();
  assert.equal((await ask()).id, first.id);
  await tick();
  const coordinator = fake.sent.at(-1)!;
  assert.equal(coordinator.role, "coordinator");
  assert.equal(goal().questions.length, 1);
  fake.finish({ answers: [{ ...answer, questionId: first.id }] }, coordinator);
  await tick();
  restart();
  await tick();
  assert.equal(fake.sent.length, 3);
  fake.finish(
    { summary: "Independent work complete", outcome: "partial", evidence: [] },
    worker,
  );
  await tick();
  const resumed = fake.sent.at(-1)!;
  assert.equal(resumed.agent, worker.agent);
  assert.ok(resumed.message!.includes(answer.answer));
});

test("an unanswered blocking question prevents review even after an explicit readiness claim and restart", async (t) => {
  const { fake, tick, restart, settle, goal } = setup(t);
  await tick();
  fake.finish({ jobs: [task] });
  await tick();
  fake.finish(question);
  await tick();
  fake.finish({ ready: true, evidence: [proof] });
  await tick();
  restart();
  await settle();
  assert.equal(goal().reviews.length, 0);
  assert.equal(goal().questions.length, 1);
  assert.equal(goal().questions[0].answer, undefined);
});

test("an amendment supersedes an in-flight answer without reviving the old worker", async (t) => {
  const { fake, tick, restart, goal } = setup(t);
  await tick();
  fake.finish({ jobs: [task] });
  await tick();
  fake.finish(question);
  await tick();
  const coordinator = fake.sent.at(-1)!;
  await tick({ type: "amend", text: "Only provide the final byte count." });
  restart();
  fake.finish({ answers: [answer] }, coordinator);
  await tick();
  assert.equal(fake.sent.filter((turn) => turn.role === "worker").length, 1);
  assert.match(fake.sent.at(-1)!.instruction, /final byte count/);
  assert.ok(goal().questions[0].invalid);
});

test("out-of-order answers for two simultaneous questions each go to the owning worker only", async (t) => {
  const { fake, tick, restart } = setup(t);
  await tick();
  fake.finish({ jobs: [task, { ...task, task: "docs", scope: "docs.txt" }] });
  await tick();
  const [, greeting, docs] = fake.sent;
  fake.finish(question, greeting);
  fake.finish({ question: "Which examples should be documented?" }, docs);
  await tick();
  const wake = fake.sent.at(-1)!;
  assert.equal(wake.role, "coordinator");
  assert.match(wake.instruction, /Q1/);
  assert.match(wake.instruction, /Q2/);
  restart();
  fake.finish({
    answers: [{ questionId: "Q2", answer: "Only the CLI example." }, answer],
  });
  await tick();
  const replies = fake.sent.filter(
    (turn) => turn.role === "worker" && !turn.first,
  );
  assert.equal(replies.length, 2);
  const forGreeting = replies.find(
    (turn) => turn.agent === greeting.agent,
  )!.message!;
  const forDocs = replies.find((turn) => turn.agent === docs.agent)!.message!;
  assert.ok(forGreeting.includes(answer.answer));
  assert.doesNotMatch(forGreeting, /CLI example/);
  assert.match(forDocs, /CLI example/);
  assert.ok(!forDocs.includes(answer.answer));
});

test("a worker can ask a question on its first observed turn after a permission is resolved", async (t) => {
  const { fake, tick, goal, restart } = setup(t);
  await tick();
  fake.finish({ jobs: [task] });
  await tick();
  fake.view.permission = "Allow read access";
  await tick();
  assert.equal(goal().status, "BLOCKED");
  restart();
  fake.view.permission = undefined;
  fake.finish(question);
  await tick();
  assert.equal(fake.sent.at(-1)!.role, "coordinator");
  assert.ok(fake.sent.at(-1)!.instruction.includes(question.question));
});

test("a rejected answer batch cannot wake any worker with a partially accepted answer", async (t) => {
  const { fake, tick, restart, goal } = setup(t);
  await tick();
  fake.finish({ jobs: [task] });
  await tick();
  const worker = fake.sent[1];
  fake.finish({ question: "Which encoding?" });
  await tick();
  fake.finish({
    answers: [
      { questionId: "Q1", answer: "UTF-16" },
      { questionId: "Q99", answer: "Unknown question" },
    ],
  });
  await tick();
  restart();
  assert.equal(goal().questions[0].answer, undefined);
  assert.equal(fake.sent.at(-1)!.role, "coordinator");
  fake.finish({ answers: [{ questionId: "Q1", answer: "UTF-8" }] });
  await tick();
  const resumed = fake.sent.at(-1)!;
  assert.equal(resumed.agent, worker.agent);
  assert.match(resumed.instruction, /UTF-8/);
  assert.doesNotMatch(resumed.instruction, /UTF-16/);
});
