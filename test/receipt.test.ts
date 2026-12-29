import { test } from "node:test";
import assert from "node:assert/strict";
import type { PaseoAgentHandle } from "@getpaseo/client";
import { setup } from "./harness.ts";
import { receipt, rewindCoordinator } from "../server/paseo.ts";

test("a later chat on the coordinator cannot supply usage, calls or output for an earlier goal turn", async () => {
  const entries = [
    { type: "user_message", clientMessageId: "goal" },
    { type: "tool_call", callId: "build" },
    { type: "tool_call", callId: "build" },
    { type: "assistant_message", text: '{"ready":true}' },
    { type: "user_message", clientMessageId: "chat" },
    { type: "tool_call", callId: "check" },
    { type: "assistant_message", text: "follow-up" },
  ].map((item, i) => ({
    item,
    timestamp: new Date(i * 1000).toISOString(),
    turnId: i < 4 ? "first" : "second",
  }));
  const ref = {
    timeline: {
      async refetch({ cursor }: { cursor?: string }) {
        return cursor
          ? { entries: entries.slice(0, 2) }
          : { entries: entries.slice(2), startCursor: "older", hasOlder: true };
      },
    },
  } as unknown as PaseoAgentHandle;
  const usage = { inputTokens: 17 };
  const result = await receipt(ref, "goal", usage);
  assert.deepEqual(result.output, { ready: true });
  assert.equal(result.receipt?.lastUsage, undefined);
  assert.equal(result.receipt?.toolCalls, 1);
  assert.equal(result.receipt?.lastActivityAt, entries[3].timestamp);
  assert.equal((await receipt(ref, "chat", usage)).receipt?.lastUsage, usage);
});

test("coordinator rewind uses the oldest provider message ID and preserves manual chats", async (t) => {
  const { goal, fake, tick } = setup(t);
  await tick();
  const first = fake.sent[0];
  fake.finish({ inspect: { tool: "get_document", id: "PLAN.md" } });
  await tick();
  const second = fake.sent[1];
  fake.finish({ ready: true });
  await tick();
  const g = goal();
  const row = {
    id: first.agent,
    metadata: { "ompaseo.goal": g.id, "ompaseo.role": "coordinator" },
    cwd: g.target.cwd,
    workspaceId: g.target.workspaceId,
    capabilities: { supportsRewindConversation: true },
    pendingPermissions: [],
  };
  const entries = [second, first].map((turn) => ({
    item: {
      type: "user_message",
      clientMessageId: turn.id,
      messageId: "provider-" + turn.id,
    },
  }));
  const calls: unknown[] = [];
  const ref = {
    async refresh() {
      return { agent: row };
    },
    timeline: {
      async *pages() {
        for (const entry of entries) yield { entries: [entry] };
      },
    },
    queue: {
      async list() {
        return { items: [] };
      },
    },
    async rewind(options: unknown) {
      calls.push(options);
    },
  } as unknown as PaseoAgentHandle;
  assert.equal(await rewindCoordinator(g, ref), true);
  assert.deepEqual(calls, [
    { mode: "conversation", messageId: "provider-" + first.id },
  ]);
  entries.unshift({
    item: {
      type: "user_message",
      clientMessageId: "manual",
      messageId: "other",
    },
  });
  assert.equal(await rewindCoordinator(g, ref), false);
  entries.shift();
  row.capabilities.supportsRewindConversation = false;
  assert.equal(await rewindCoordinator(g, ref), false);
  assert.equal(calls.length, 1);
});
