import { test } from "node:test";
import assert from "node:assert/strict";
import type { PaseoAgentHandle } from "@getpaseo/client";
import { receipt } from "../server/paseo.ts";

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
