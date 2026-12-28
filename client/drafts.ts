import { settingsRpc, type RpcInput, type RpcOutput } from "@getpaseo/plugin";
import { goalDrafts, type Draft, type GoalDrafts } from "../shared/inbox.ts";

export const draftRpc = settingsRpc(goalDrafts.id);

export function draftFor(values: GoalDrafts, home: string) {
  const key = JSON.stringify([home, values.host]);
  const draft: Draft = values.drafts[key] ?? { request: "", mode: "directory" };
  return {
    draft,
    edit(change: Partial<Draft>): GoalDrafts {
      return {
        ...values,
        home,
        drafts: { ...values.drafts, [key]: { ...draft, ...change } },
      };
    },
  };
}

type Write = (
  input: RpcInput<typeof draftRpc.write>,
) => Promise<RpcOutput<typeof draftRpc.write>>;

// Keep one write in flight. The most recent edit follows it using the returned
// revision, even if the composer unmounts before the first write finishes.
export function draftWriter(
  revision: string,
  write: Write,
  report: (error: string) => void,
) {
  let pending: GoalDrafts | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let saving = false;
  async function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (saving || !pending) return;
    const values = pending;
    saving = true;
    try {
      const result = await write({ values, revision });
      if (result.status !== "saved") throw Error(result.error);
      revision = result.revision;
      if (pending === values) pending = undefined;
      report("");
    } catch (error) {
      report(String(error));
      return;
    } finally {
      saving = false;
    }
    if (pending && timer === undefined) void flush();
  }
  return {
    queue(values: GoalDrafts, typing = false) {
      pending = values;
      clearTimeout(timer);
      if (typing) timer = setTimeout(flush, 300);
      else void flush();
    },
    discard() {
      clearTimeout(timer);
      pending = undefined;
    },
    flush,
  };
}
