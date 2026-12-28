import assert from "node:assert/strict";
import { test } from "node:test";
import { draftFor, draftWriter } from "../client/drafts.ts";
import { goalDrafts, type GoalDrafts } from "../shared/inbox.ts";

const empty = goalDrafts.schema.parse({});
const request = "  preserve indentation\n\n";
const project = { request, cwd: "/work/project", mode: "worktree" as const };

test("switching host or orchestrator isolates drafts and dispatch clears only the submitted text", () => {
  const local = draftFor(empty, "Personal").edit(project);
  const remote = { ...local, host: "remote" };
  assert.equal(draftFor(remote, "Personal").draft.cwd, undefined);
  const changed = draftFor(remote, "Personal").edit({ request: "remote work" });
  const other = draftFor(changed, "Team").edit({ request: "team work" });
  const restored = goalDrafts.schema.parse(JSON.parse(JSON.stringify(other)));
  assert.equal(restored.home, "Team");
  assert.equal(restored.host, "remote");
  const original = draftFor({ ...restored, host: "local" }, "Personal");
  assert.deepEqual(original.draft, project);
  const cleared = original.edit({ request: "" });
  assert.deepEqual(draftFor(cleared, "Personal").draft, {
    ...project,
    request: "",
  });
  assert.equal(
    draftFor({ ...cleared, host: "remote" }, "Personal").draft.request,
    "remote work",
  );
});

test("edits and a dispatch during an in-flight save cannot resurrect the old text", async () => {
  const first = draftFor(empty, "Personal").edit({ request });
  const second = draftFor(first, "Personal").edit(project);
  const cleared = draftFor(second, "Personal").edit({ request: "" });
  const writes: { revision: string; values: GoalDrafts }[] = [];
  const writer = draftWriter(
    "v1",
    async ({ revision, values }) => {
      writes.push({ revision, values: goalDrafts.schema.parse(values) });
      return { status: "saved", revision: "v" + (writes.length + 1), values };
    },
    (error) => assert.equal(error, ""),
  );
  writer.queue(first);
  writer.queue(second, true);
  writer.queue(cleared);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(writes, [
    { revision: "v1", values: first },
    { revision: "v2", values: cleared },
  ]);
});

test("closing with pending typing flushes the latest draft and a failed write stays retryable", async () => {
  const latest = draftFor(empty, "Personal").edit(project);
  const errors: string[] = [];
  let online = false;
  let saved;
  const writer = draftWriter(
    "initial",
    async ({ values }) => {
      if (!online) throw Error("offline");
      saved = values;
      return { status: "saved", revision: "next", values };
    },
    (error) => errors.push(error),
  );
  writer.queue(empty, true);
  writer.queue(latest, true);
  await writer.flush();
  assert.match(errors[0], /offline/);
  online = true;
  await writer.flush();
  assert.deepEqual(saved, latest);
  assert.equal(errors.at(-1), "");
});
