import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  symlinkSync,
  mkdirSync,
  utimesSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { targetFor } from "../server/home.ts";
import { browse, selectedTarget } from "../server/directories.ts";
import { settings } from "../server/model.ts";
import { treeDigest, descendants } from "../server/tree.ts";

test("a grandchild listed before its parent still belongs to the live tree", () => {
  const child = (id: string, parent: string) => ({
    id,
    labels: { "paseo.parent-agent-id": parent },
  });
  const ids = descendants(new Set(["owner"]), [
    child("running", "idle"),
    child("unrelated", "another"),
    child("idle", "owner"),
  ]);
  assert.deepEqual(ids, new Set(["owner", "idle", "running"]));
});

test("a timestamp change is quiet but a same-length file edit invalidates a review", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ompaseo-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "artifact");
  writeFileSync(file, "yes");
  const before = await treeDigest(dir);
  utimesSync(file, 1, 1);
  assert.equal(await treeDigest(dir), before);
  writeFileSync(file, "bad");
  assert.notEqual(await treeDigest(dir), before);
});

test("project selection rejects home aliases and preserves a remote Windows path", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ompaseo-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, "home");
  mkdirSync(home);
  const profiles = [settings.parse({ name: "safe", home })];
  symlinkSync(home, join(dir, "alias"));
  for (const cwd of [dir, join(dir, "alias")])
    assert.throws(
      () => targetFor({ host: "local", cwd }, profiles),
      /separate/,
    );
  const remote = { host: "srv_windows", cwd: "C:\\Users\\franc\\work" };
  assert.deepEqual(targetFor(remote, profiles), remote);
});

test("a project can be selected through a protected ancestor but cannot be redirected before dispatch", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ompaseo-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, "home");
  const work = join(dir, "new project");
  mkdirSync(home);
  mkdirSync(work);
  const configs = [settings.parse({ name: "Personal", home })];
  const files = {
    async listDirectory() {
      const metadata = { size: 0, modifiedAt: "", path: "" };
      return {
        path: ".",
        entries: [
          { ...metadata, name: "new project", kind: "directory" as const },
          { ...metadata, name: "notes", kind: "file" as const },
        ],
      };
    },
    async getDirectorySuggestions(): Promise<never> {
      throw Error("Unexpected lookup");
    },
  };
  const page = await browse(files, "local", dir, configs);
  assert.ok(page.restriction);
  assert.deepEqual(page.children, [work]);
  const dispatch = () => selectedTarget(files, "local", work, configs);
  assert.deepEqual(await dispatch(), { host: "local", cwd: work });
  rmSync(work, { recursive: true });
  await assert.rejects(dispatch(), /existing/);
  mkdirSync(join(dir, "other"));
  symlinkSync(join(dir, "other"), work);
  await assert.rejects(dispatch(), /changed/);
});

test("Windows navigation uses the destination path and dispatch rejects a missing remote folder", async () => {
  const host = "srv_windows";
  const project = "C:\\work\\shop";
  const files = {
    async getDirectorySuggestions(): Promise<never> {
      throw Error("Unexpected lookup");
    },
    async listDirectory(cwd: string) {
      if (cwd !== "C:\\work") throw Error("Directory not found");
      return {
        path: ".",
        entries: [
          {
            name: "shop",
            kind: "directory" as const,
            size: 0,
            modifiedAt: "",
            path: "shop",
          },
        ],
      };
    },
  };
  const page = await browse(files, host, "C:/work/", []);
  assert.equal(page.parent, "C:\\");
  assert.deepEqual(page.children, [project]);
  await assert.rejects(selectedTarget(files, host, project, []), /not found/);
  await assert.rejects(selectedTarget(files, host, "C:shop", []), /absolute/);
});
