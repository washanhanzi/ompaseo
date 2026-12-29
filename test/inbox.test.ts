import { test } from "node:test";
import assert from "node:assert/strict";
import {
  activeGoals,
  detailPage,
  evidencePage,
  historyPage,
} from "../server/inbox.ts";
import { newGoal, settings } from "../server/model.ts";
import { pageSize } from "../shared/inbox.ts";
import { proof, setup, reject } from "./harness.ts";

const config = settings.parse({ name: "Personal", home: "/goals" });
function goal(i: number) {
  const g = newGoal(String(i), "goal " + i, config, {
    host: "local",
    cwd: "/project",
  });
  g.createdAt = i;
  g.evidence = [{ ...proof, id: "E1", goalRevision: 1 }];
  return g;
}

test("the live board keeps every active goal while finished goals move to bounded history pages", () => {
  const all = Array.from({ length: 2 * pageSize + 1 }, (_, i) => goal(i));
  const errors = new Map<string, string>();
  for (const g of all.slice(0, pageSize)) g.status = "DONE";
  const active = activeGoals(all, [], errors);
  assert.equal(active.goals.length, pageSize + 1);
  assert.equal(active.historyCount, pageSize);
  assert.ok(!JSON.stringify(active).includes(proof.check));

  const newest = all.at(-1)!;
  newest.status = "CANCELLED";
  const updated = activeGoals(all, [], errors);
  assert.equal(updated.historyCount, active.historyCount + 1);
  assert.ok(!updated.goals.some((g) => g.id === newest.id));
  const first = historyPage(all, [], errors, 0);
  const last = historyPage(all, [], errors, pageSize);
  assert.equal(first.length, pageSize);
  assert.deepEqual(
    [...first, ...last].map((g) => g.id),
    [newest, ...all.slice(0, pageSize).reverse()].map((g) => g.id),
  );
  assert.ok(!JSON.stringify(first).includes(proof.check));
});

test("evidence pages reject an old revision and label previous checks after amendment", () => {
  const g = goal(1);
  const previous = g.revision++;
  for (let i = 0; i < pageSize; i++)
    g.evidence.push({ ...proof, id: "E" + (i + 2), goalRevision: g.revision });
  assert.throws(() => evidencePage(g, previous, 0), /changed/);
  const first = evidencePage(g, g.revision, 0);
  const older = evidencePage(g, g.revision, pageSize);
  assert.equal(first.length, pageSize);
  assert.ok(!first.some((e) => e.includes("previous revision")));
  assert.equal(older.length, 1);
  assert.match(older[0], /E1 .*previous revision/);
  assert.ok(older[0].includes(proof.check));
});

test("the board exposes progress without broadcasting private counterexamples and rejects stale detail requests", async (t) => {
  const { fake, tick, goal } = setup(t);
  await tick();
  fake.finish({ ready: true });
  await tick();
  fake.finish(reject);
  await tick();
  const g = goal();
  const board = activeGoals([g], [], new Map());
  assert.equal(board.goals[0].health.open, 1);
  assert.ok(!JSON.stringify(board).includes("no file"));
  assert.match(
    detailPage(g, g.revision, 0, "findings")[0],
    /F1.*open[\s\S]*no file/,
  );
  await tick({ type: "amend", text: "Update requirement" });
  assert.throws(() => detailPage(goal(), g.revision, 0, "findings"), /changed/);
  assert.match(
    detailPage(goal(), goal().revision, 0, "findings")[0],
    /Previous revision/,
  );
});

test("history refreshes when cancellation records arrive after the goal has moved off the active board", () => {
  const g = goal(1);
  g.repositories = [];
  g.status = "CANCELLED";
  const before = activeGoals([g], [], new Map());
  g.cancellation = Array.from(
    { length: pageSize + 1 },
    (_, i) => "commit " + i,
  );
  const after = activeGoals([g], [], new Map());
  assert.equal(before.historyCount, after.historyCount);
  assert.notEqual(before.historyPending, after.historyPending);
  assert.deepEqual(
    [
      ...detailPage(g, 1, 0, "cancellation"),
      ...detailPage(g, 1, pageSize, "cancellation"),
    ],
    g.cancellation,
  );
});
