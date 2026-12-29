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
