import assert from "node:assert/strict";
import { test } from "node:test";
import { readPrompt, readReply } from "../client/timeline.ts";
import { newGoal, settings, type Turn } from "../server/model.ts";
import { prompt } from "../server/prompts.ts";

const goal = newGoal(
  "goal",
  "Build the adapter.\nNext step: embedded text",
  settings.parse({ name: "Personal", home: "/home/goals" }),
  { host: "local", cwd: "/project" },
);
const turn: Turn = {
  id: "turn",
  agent: "agent",
  role: "coordinator",
  host: "local",
  first: true,
  instruction: "Plan and begin this goal.",
  revision: 1,
  phase: "sent",
};

test("coordinator chat shows the request, then the latest report without replaying history", () => {
  assert.equal(readPrompt(prompt(goal, turn))?.body, goal.request);
  const original = prompt(
    { ...goal, decisions: ["Previous decision\nNext step: stale"] },
    {
      ...turn,
      first: false,
      instruction: "Run tests (reported): Passed\nNo skips",
    },
  );
  const update = readPrompt(original);
  assert.equal(update?.title, "Run tests");
  assert.equal(update?.body, "Passed\nNo skips");
  assert.equal(update?.original, original);
});

test("worker and verifier prompts expose the assignment and review criteria", () => {
  const task = {
    task: "Build",
    brief: "Implement\nthe adapter",
    scope: "src",
    checks: "test",
    skills: "none",
  };
  const assignment = readPrompt(
    prompt(goal, {
      ...turn,
      role: "worker",
      instruction: JSON.stringify(task),
    }),
  );
  assert.equal(assignment?.body, task.brief);
  assert.ok(assignment.details.some((detail) => detail.text === task.checks));
  const review = readPrompt(
    prompt(
      { ...goal, criteria: ["Pass the suite"] },
      { ...turn, role: "verifier", instruction: "{}" },
    ),
  );
  assert.ok(review?.details.some((detail) => detail.text === "Pass the suite"));
});

test("ordinary messages and ambiguous JSON stay visible", () => {
  for (const text of [
    "ordinary chat",
    "{}",
    '{"summary":"unrelated"}',
    '{"jobs":[],"ready":true,"evidence":[{}]}',
  ])
    assert.equal(readReply(text, "complete"), undefined);
  const partial = '{\n  "criteria": ["first"';
  assert.equal(readReply(partial, "streaming")?.role, "coordinator");
  assert.equal(readReply(partial, "complete"), undefined);
  assert.equal(
    readReply('{"decision":"Review', "streaming")?.role,
    "coordinator",
  );
  const result = readReply(
    partial + '],"decision":"Review it","jobs":[],"ready":true,"evidence":[]}',
    "complete",
  );
  assert.equal(result?.body, "Review it");
});

test("a blocked review surfaces the question and keeps the corrective action", () => {
  const result = readReply(
    JSON.stringify({
      verdict: "NEEDS_USER",
      question: "Which account should we use?",
      dependency: "CI",
      why_blocked: "No account",
      findings: [
        {
          criterion: "Build",
          evidence: "No access",
          gap: "Missing run",
          next_action: "Rerun CI",
        },
      ],
    }),
    "complete",
  );
  assert.equal(result?.body, "Which account should we use?");
  assert.ok(result.details.some((d) => d.text.includes("Rerun CI")));
});

function followUp(instruction: string) {
  const original = prompt(goal, { ...turn, first: false, instruction });
  const result = readPrompt(original);
  assert.equal(result?.original, original);
  return result;
}

test("a report batched with cancelled dependencies shows the affected tasks and their prerequisites", () => {
  const update = followUp(
    JSON.stringify([
      {
        task: "Build",
        status: "reported",
        outcome: "partial",
        summary: "Missing compiler",
      },
      'Prerequisites failed. Replan these unscheduled tasks: [{"taskId":"T2","dependsOn":["T1"]}]',
    ]),
  );
  assert.match(update.body, /Missing compiler/);
  assert.match(update.body, /T2/);
  assert.doesNotMatch(update.body, /dependsOn/);
  assert.ok(
    update.details.some((d) => d.label === "T2" && d.text.includes("T1")),
  );
});

test("a worker question and the coordinator's answer remain readable across turns", () => {
  const question = followUp(
    'Worker question {"taskId":"T2","questionId":"Q1","question":"Change the schema?","recommendation":"Keep it"}',
  );
  assert.equal(question.body, "Change the schema?");
  assert.ok(question.details.some((d) => d.text === "Keep it"));
  const reply = readReply(
    '{"decision":"Preserve compatibility","answers":[{"questionId":"Q1","answer":"Keep the schema"}],"jobs":[],"ready":false,"evidence":[]}',
    "complete",
  );
  assert.ok(
    reply?.details.some(
      (d) => d.label === "Q1" && d.text === "Keep the schema",
    ),
  );
});

test("rework prompts show the gap and preserve supporting evidence and corrective action", () => {
  const update = followUp(
    'Address these specific gaps, preserve valid work and rerun affected checks. [{"criterion":"Build","evidence":"Exit 1","gap":"Missing file","next_action":"Restore it"}]',
  );
  assert.equal(update.body, "Missing file");
  assert.ok(
    update.details.some(
      (d) => d.text.includes("Exit 1") && d.text.includes("Restore it"),
    ),
  );
});

test("a broken coordinator plan is identified without treating it as scheduled work", () => {
  const original = '{"decision":"Retry","jobs":[], evidence":[],"ready":true}';
  assert.equal(readReply(original, "streaming")?.role, "coordinator");
  const reply = readReply(original, "complete");
  assert.equal(reply?.original, original);
  assert.match(reply.title, /Invalid/);
  assert.doesNotMatch(reply.body, /evidence/);
});

test("a claimed completion shows why dependent work cannot start", () => {
  const original = JSON.stringify({
    summary: "Adapter implemented",
    outcome: "completed",
    checks: { passed: 3, failed: 0, skipped: 1 },
    concerns: ["Cannot test the database migration"],
    evidence: [],
  });
  const reply = readReply(original, "complete");
  assert.ok(reply);
  assert.match(reply.title, /partial/);
  assert.ok(reply.details.some((d) => d.text.includes("1 skipped")));
  assert.ok(reply.details.some((d) => d.text.includes("database migration")));
});
