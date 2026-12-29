import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { baseline, checkoutDigest } from "../server/repositories.ts";
import { setup, task, proof, pass } from "./harness.ts";

function repo(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "ompaseo-git-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd, encoding: "utf8" },
    ).trim();
  git("init", "--quiet");
  const write = (file: string, value = file) =>
    writeFileSync(join(cwd, file), value);
  const commit = (file: string) => {
    write(file);
    git("add", "--", file);
    git("commit", "-qm", file);
    return git("rev-parse", "HEAD");
  };
  return { cwd, git, write, commit };
}

test("a second checkout invalidates review on file, staging or HEAD-only changes", async (t) => {
  const primary = repo(t),
    secondary = repo(t);
  const { fake, goal, tick } = setup(t);
  goal().target = { host: "local", cwd: primary.cwd };
  goal().repositories = await baseline(primary.cwd, [secondary.cwd]);
  fake.observe = async () => ({
    ...structuredClone(fake.view),
    tree: () => checkoutDigest(goal()),
  });
  await tick();
  fake.finish({ ready: true, evidence: [proof] });
  await tick();
  fake.finish(pass);
  secondary.write("file");
  await tick();
  assert.ok(goal().reviews[0].invalid);
  assert.notEqual(goal().status, "DONE");
  const before = await checkoutDigest(goal());
  secondary.git("add", "file");
  assert.notEqual(await checkoutDigest(goal()), before);
  secondary.git("commit", "-qm", "first");
  const clean = await checkoutDigest(goal());
  secondary.git("commit", "--allow-empty", "-qm", "empty");
  assert.notEqual(await checkoutDigest(goal()), clean);
  mkdirSync(join(primary.cwd, "subdir"));
  await assert.rejects(
    baseline(primary.cwd, [join(primary.cwd, "subdir")]),
    /checkout root/,
  );
});

test("cancellation retains worker claims, existing and unclaimed edits without touching either index", async (t) => {
  const primary = repo(t),
    secondary = repo(t);
  const { fake, goal, tick, restart } = setup(t);
  secondary.commit("base");
  secondary.write("prior");
  goal().target = { host: "local", cwd: primary.cwd };
  goal().repositories = await baseline(primary.cwd, [secondary.cwd]);
  await tick();
  fake.finish({ jobs: [task] });
  await tick();
  const owned = secondary.commit("owned");
  fake.finish({
    summary: "built",
    evidence: [proof],
    changes: [
      { repository: secondary.cwd, commits: [owned], files: ["owned"] },
    ],
  });
  await tick();
  fake.finish({ jobs: [{ ...task, scope: "unfinished.txt" }] });
  await tick();
  const other = secondary.commit("other");
  primary.write("unfinished.txt");
  primary.git("add", "unfinished.txt");
  const index = readFileSync(join(primary.cwd, ".git/index"));
  restart();
  await tick({ type: "cancel" });
  restart();
  const lines = goal().cancellation!.join("\n");
  assert.match(lines, new RegExp("Reported by T1 .*" + owned));
  assert.match(lines, new RegExp("Unattributed commit .*" + other));
  assert.match(lines, /Pre-existing .*prior/);
  assert.match(lines, /Interrupted T1 .*unfinished.txt/);
  assert.match(lines, /Working tree .*A  unfinished.txt/);
  assert.deepEqual(readFileSync(join(primary.cwd, ".git/index")), index);
  assert.equal(secondary.git("rev-parse", "HEAD"), other);
});
