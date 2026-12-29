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

test("only recognizable replies replace chat and invalid final JSON stays visible", () => {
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
