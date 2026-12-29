import { test } from "node:test";
import assert from "node:assert/strict";
import type { PaseoApi } from "@getpaseo/client";
import { directory } from "../server/directory.ts";

function host(list: (cursor?: string) => Promise<unknown>) {
  return {
    agents: {
      list: ({ page }: { page: { cursor?: string } }) => list(page.cursor),
    },
  } as unknown as PaseoApi;
}

function page(id: string, nextCursor?: string) {
  return { entries: [{ agent: { id } }], pageInfo: { nextCursor } };
}

test("overlapping goals share all pages on one host and the next poll sees new agents", async () => {
  const cursors: (string | undefined)[] = [];
  const secondPage = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let updated = false;
  const api = host(async (cursor) => {
    cursors.push(cursor);
    if (updated) return page("replacement");
    if (!cursor) return page("worker", "more");
    secondPage.resolve();
    await resume.promise;
    return page("child");
  });
  const first = directory(api);
  await secondPage.promise;
  const concurrent = directory(api);
  const remote = directory(host(async () => page("remote")));
  resume.resolve();
  for (const result of await Promise.all([first, concurrent])) {
    assert.deepEqual(result, [{ id: "worker" }, { id: "child" }]);
  }
  assert.deepEqual(await remote, [{ id: "remote" }]);
  assert.deepEqual(cursors, [undefined, "more"]);
  updated = true;
  assert.deepEqual(await directory(api), [{ id: "replacement" }]);
});

test("a failed page rejects every observer and the next poll starts over", async () => {
  let offline = true;
  const api = host(async (cursor) => {
    if (cursor) throw Error("host disconnected");
    return offline ? page("partial", "more") : page("reconnected");
  });
  await Promise.all([
    assert.rejects(directory(api), /host disconnected/),
    assert.rejects(directory(api), /host disconnected/),
  ]);
  offline = false;
  assert.deepEqual(await directory(api), [{ id: "reconnected" }]);
});
