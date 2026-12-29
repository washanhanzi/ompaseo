import type { PaseoAgent, PaseoApi } from "@getpaseo/client";

const inFlight = new WeakMap<PaseoApi, Promise<readonly PaseoAgent[]>>();

// Goals sharing a host can share a scan, but each later poll needs fresh state.
export function directory(api: PaseoApi) {
  const pending = inFlight.get(api);
  if (pending) return pending;
  const request = scan(api).finally(() => {
    inFlight.delete(api);
  });
  inFlight.set(api, request);
  return request;
}

async function scan(api: PaseoApi) {
  const agents: PaseoAgent[] = [];
  let cursor: string | undefined;
  do {
    const page = await api.agents.list({
      includeBackground: true,
      page: { limit: 200, cursor },
    });
    agents.push(...page.entries.map((e) => e.agent));
    cursor = page.pageInfo.nextCursor ?? undefined;
  } while (cursor);
  return agents;
}
