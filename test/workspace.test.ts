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

test("workspace selection rejects home aliases and preserves a remote Windows path", (t) => {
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
