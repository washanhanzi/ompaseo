import {
  answer,
  ask,
  updatePrefix,
  type Answer,
  type Ask,
} from "../shared/messages.ts";
import type { Goal, Question, Turn } from "./model.ts";

export function openQuestions(g: Goal): Question[] {
  return g.questions.filter(
    (q) => !q.answer && !q.invalid && q.revision === g.revision,
  );
}

export function questionUpdate(q: Question) {
  return (
    updatePrefix.question +
    JSON.stringify({
      questionId: q.id,
      taskId: q.taskId,
      question: q.question,
      context: q.context,
      recommendation: q.recommendation,
      blocking: q.blocking,
    })
  );
}

// The reducer can also process a final JSON response on a just-ended turn.
function checkCaller(g: Goal, turn: Turn, role: Turn["role"]) {
  if (
    ["DONE", "CANCELLED", "PAUSED"].includes(g.status) ||
    (g.status === "BLOCKED" && turn.phase !== "ended") ||
    turn.role !== role ||
    turn.phase === "void" ||
    turn.revision !== g.revision ||
    g.turns.findLast((t) => t.agent === turn.agent)?.id !== turn.id
  )
    throw Error("No current " + role + " turn for this question.");
}

function owner(g: Goal, attemptId: string | undefined) {
  const attempt = g.attempts.find((a) => a.id === attemptId);
  const task = g.tasks.find((task) => task.id === attempt?.taskId);
  if (
    !attempt ||
    !task ||
    attempt.status === "cancelled" ||
    attempt.revision !== g.revision ||
    task.revision !== g.revision ||
    task.owner !== attempt.agent ||
    task.attempts.at(-1) !== attempt.id
  )
    throw Error("Worker no longer owns this task.");
  return attempt;
}

export function askQuestion(g: Goal, turn: Turn, input: Ask): Question {
  checkCaller(g, turn, "worker");
  const attempt = owner(g, turn.attemptId);
  if (attempt.agent !== turn.agent || attempt.turnIds.at(-1) !== turn.id)
    throw Error("Worker turn does not own this attempt.");
  const data = ask.parse(input);
  // A tool call may be retried, or repeated in the final JSON response.
  const saved = g.questions.find(
    (q) => q.turnId === turn.id && q.question === data.question,
  );
  if (saved) return saved;
  const q: Question = {
    ...data,
    id: "Q" + (g.questions.length + 1),
    turnId: turn.id,
    revision: turn.revision,
    attemptId: attempt.id,
    taskId: attempt.taskId,
  };
  g.questions.push(q);
  g.pending.push(questionUpdate(q));
  return q;
}

export function answerQuestion(g: Goal, turn: Turn, input: Answer): Question {
  checkCaller(g, turn, "coordinator");
  if (turn.agent !== g.coordinator) throw Error("Coordinator has changed.");
  const data = answer.parse(input);
  const q = g.questions.find((q) => q.id === data.questionId);
  if (!q || q.invalid || q.revision !== g.revision)
    throw Error("Unknown or expired question in this goal.");
  if (q.answer && q.answer !== data.answer)
    throw Error("Question already has a different answer.");
  if (!q.answer) {
    owner(g, q.attemptId);
    q.answer = data.answer;
  }
  return q;
}
