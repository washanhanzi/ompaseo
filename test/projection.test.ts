import assert from "node:assert/strict";
import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { project } from "../server/home.ts";
import { readDocument } from "../server/documents.ts";
import { setup, task } from "./harness.ts";
import { newGoal, settings } from "../server/model.ts";

function projection(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "ompaseo-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const goal = newGoal(
    "example",
    "greeting",
    settings.parse({ name: "test", home }),
    { host: "local", cwd: "/work" },
  );
  const dir = join(home, "goals", goal.id);
  project(goal);
  return { goal, dir };
}

test("a usage-only update preserves the brief, criteria and evidence files across state clones", (t) => {
  const { dir, goal } = projection(t);
  const stable = ["brief.json", "criteria.json", "evidence.json"].map((f) =>
    join(dir, f),
  );
  const before = stable.map((f) => lstatSync(f).ino);
  const changed = structuredClone(goal);
  changed.lookups = { get_evidence: 2 };
  project(changed);
  const usage = JSON.parse(readFileSync(join(dir, "usage.json"), "utf8"));
  assert.equal(usage.summary.lookups.get_evidence, 2);
  assert.deepEqual(
    stable.map((f) => lstatSync(f).ino),
    before,
  );
});

test("an unchanged goal repairs a missing, altered or redirected projection without touching the symlink target", (t) => {
  const { dir, goal } = projection(t);
  const files = ["brief.json", "criteria.json", "evidence.json"].map((f) =>
    join(dir, f),
  );
  const before = files.map((f) => readFileSync(f, "utf8"));
  const [brief, criteria, evidence] = files;
  rmSync(brief);
  writeFileSync(criteria, before[1].replace("greeting", "unwanted"));
  utimesSync(criteria, 1, 1);
  rmSync(evidence);
  const target = join(dir, "external");
  writeFileSync(target, "unchanged");
  symlinkSync(target, evidence);
  project(goal);
  assert.equal(readFileSync(target, "utf8"), "unchanged");
  assert.ok(lstatSync(evidence).isFile());
  assert.deepEqual(
    files.map((f) => readFileSync(f, "utf8")),
    before,
  );
});

test("a replaced projection directory cannot redirect private goal records elsewhere", (t) => {
  const { dir, goal } = projection(t);
  const other = mkdtempSync(join(tmpdir(), "ompaseo-"));
  t.after(() => rmSync(other, { recursive: true, force: true }));
  rmSync(dir, { recursive: true });
  symlinkSync(other, dir);
  assert.throws(() => project(goal), /private goal directory/);
  assert.deepEqual(readdirSync(other), []);
});

test("a redirected Markdown directory cannot overwrite checkout files", (t) => {
  const { dir, goal } = projection(t);
  const folder = join(dir, "r1");
  const target = join(dir, "PLAN.md");
  writeFileSync(target, "outside");
  rmSync(folder, { recursive: true });
  symlinkSync(dir, folder);
  assert.throws(() => project(goal), /private goal directory/);
  assert.equal(readFileSync(target, "utf8"), "outside");
});

test("accepted Markdown survives restarts and amendments without stale phase notes entering a new revision", async (t) => {
  const { goal, tick, fake, restart } = setup(t);
  await tick();
  const id = "DESIGN.md";
  const first = { id, markdown: "## Encoding" };
  fake.finish({
    documents: [first],
    phases: [{ name: "Write", criteria: ["greeting"] }],
  });
  await tick();
  fake.finish({ documents: [{ id, markdown: "UTF-8", append: true }] });
  await tick();
  restart();
  project(goal());
  const path = join(goal().config.home, "goals", goal().id, "r1", id);
  const text = readFileSync(path, "utf8");
  assert.equal(text, "## Encoding\n\nUTF-8");
  writeFileSync(path, "untrusted");
  await tick({ type: "amend", text: "Change encoding." });
  restart();
  project(goal());
  assert.equal(readFileSync(path, "utf8"), text);
  assert.equal(readDocument(goal(), "r1/DESIGN.md"), text);
  assert.equal(readDocument(goal(), id), undefined);
  assert.match(readDocument(goal(), "PLAN.md")!, /r1\/PLAN.md/);
  assert.match(readDocument(goal(), "REQUEST.md")!, /Change encoding/);
});

test("a rejected plan cannot change notes, override generated pages or escape the goal", async (t) => {
  const { goal, tick, fake } = setup(t);
  await tick();
  for (const id of ["../ESCAPE.md", "REQUEST.md", "PHASE-9.md", "DESIGN.md"]) {
    fake.finish({
      documents: [
        { id: "NOTES.md", markdown: "partial" },
        { id, markdown: "invalid" },
      ],
      jobs: [id === "DESIGN.md" ? { ...task, criteria: ["unknown"] } : task],
    });
    await tick();
    assert.equal(goal().attempts.length, 0);
    assert.equal(readDocument(goal(), "NOTES.md"), undefined);
    assert.match(fake.sent.at(-1)!.instruction, /Plan rejected/);
  }
});
