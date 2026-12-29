import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createPaseoApi,
  type PaseoApi,
  type PaseoAgentHandle,
  type PaseoWorkspaceAgentCreateOptions,
  type PaseoAgent,
} from "@getpaseo/client";
import {
  createHostChannelTransport,
  createHostClient,
} from "@getpaseo/client/node";
import { roleLabels } from "../shared/roles.ts";
import { agentProviders, teamSettings } from "../shared/agents.ts";
import { launchConfig } from "./agents.ts";
import { directory } from "./directory.ts";
import type { Adapter } from "./engine.ts";
import {
  agentTarget,
  type Goal,
  type Turn,
  type Observation,
  type Settings,
} from "./model.ts";
import { daemonHome, targetFor } from "./home.ts";
import { baseline, checkoutDigest } from "./repositories.ts";
import { descendants } from "./tree.ts";
import { prompt } from "./prompts.ts";

function agentTitle(g: Goal, t: Turn) {
  // Use the saved attempt or review order so concurrent launches and retries keep their number.
  const number =
    t.role === "worker"
      ? g.turns
          .filter((turn) => turn.first && turn.role === "worker")
          .findIndex((turn) => turn.id === t.id) + 1
      : t.role === "verifier"
        ? g.reviews.findIndex((r) => r.id === t.id) + 1
        : 0;
  const role = roleLabels[t.role];
  return `🎯 ${role}${number ? " " + number : ""} · ${g.id.slice(0, 8)}`;
}

export async function receipt(
  ref: PaseoAgentHandle,
  id: string,
  lastUsage?: PaseoAgent["lastUsage"],
) {
  let page = await ref.timeline.refetch({ direction: "tail", limit: 50 });
  let answer: string | undefined;
  let lastActivityAt: string | undefined;
  const calls = new Set<string>();
  for (;;) {
    if (page.error || page.gap || page.staleCursor)
      throw Error(page.error ?? "Incomplete agent timeline");
    for (const { item, timestamp, turnId } of page.entries.reverse()) {
      lastActivityAt ??= timestamp;
      if (item.type === "tool_call") calls.add(item.callId);
      if (item.type === "assistant_message") answer ??= item.text;
      if (item.type === "user_message") {
        if (item.clientMessageId === id || item.messageId === id) {
          let output: unknown;
          try {
            output = JSON.parse(answer ?? "");
          } catch {
            /* Invalid/missing final JSON is handled by the reducer. */
          }
          return {
            delivered: true,
            output,
            receipt: {
              providerTurnId: turnId,
              startedAt: timestamp,
              lastActivityAt,
              toolCalls: calls.size,
              responseBytes:
                answer === undefined ? undefined : Buffer.byteLength(answer),
              lastUsage,
            },
          };
        }
        // An unrelated follow-up on this session owns the latest usage.
        lastUsage = undefined;
        lastActivityAt = undefined;
        calls.clear();
        answer = undefined;
      }
    }
    if (!page.hasOlder || !page.startCursor) return { delivered: false };
    page = await ref.timeline.refetch({
      direction: "before",
      cursor: page.startCursor,
      limit: 200,
    });
  }
}

function running(a: PaseoAgent) {
  return !!(
    a.activeTurn ||
    a.nextTurnPending ||
    a.waitingOn ||
    a.status === "running" ||
    a.status === "initializing" ||
    a.backgroundWork?.count
  );
}

// A manual message in the managed tab belongs to the user. If we cannot
// account for the entire conversation, leave it intact and use a new tab.
export async function rewindCoordinator(g: Goal, ref: PaseoAgentHandle) {
  const row = (await ref.refresh())?.agent;
  const target = agentTarget(g, "coordinator");
  if (
    !row ||
    row.id !== g.coordinator ||
    row.archivedAt ||
    row.metadata?.["ompaseo.goal"] !== g.id ||
    row.metadata?.["ompaseo.role"] !== "coordinator" ||
    row.cwd !== target.cwd ||
    (target.workspaceId && row.workspaceId !== target.workspaceId) ||
    !row.capabilities?.supportsRewindConversation ||
    running(row) ||
    row.pendingPermissions.length
  )
    return false;

  const managed = new Set(
    g.turns
      .filter(
        (t) =>
          t.role === "coordinator" && t.agent === row.id && t.phase === "ended",
      )
      .map((t) => t.id),
  );
  let first: string | undefined;
  for await (const page of ref.timeline.pages()) {
    if (page.error || page.gap || page.staleCursor) return false;
    for (const { item } of page.entries.slice().reverse()) {
      if (item.type !== "user_message") continue;
      const id = item.clientMessageId ?? item.messageId;
      if (!id || !managed.delete(id)) return false;
      first = item.messageId ?? id;
    }
  }
  if (!first) return false;
  const queue = await ref.queue.list();
  if (queue.held || queue.items.length) return false;
  const latest = (await ref.refresh())?.agent;
  if (
    !latest ||
    latest.updatedAt !== row.updatedAt ||
    running(latest) ||
    latest.pendingPermissions.length
  )
    return false;
  // The SDK also gates rewind on the remote host's features.rewind flag.
  await ref.rewind({ messageId: first, mode: "conversation" });
  return true;
}

export class Paseo implements Adapter {
  private readonly connection;
  private readonly configs: Settings[];
  private readonly local: PaseoApi;
  private readonly scopes = new Map<string, Promise<PaseoApi>>();
  private readonly changed: (id?: string) => void;
  private readonly silent = new Map<string, string>();
  private readonly ready: Promise<void>;
  private readonly remoteStreams = new Map<string, () => void>();
  private readonly onStop: (agent: string) => void;

  private watchRemote(ref: PaseoAgentHandle) {
    if (this.remoteStreams.has(ref.id)) return;
    const stream = ref.timeline.subscribe(({ event }) => {
      if (event.type === "turn_canceled") this.onStop(ref.id);
      if (
        [
          "turn_canceled",
          "turn_completed",
          "turn_failed",
          "subscription_restored",
        ].includes(event.type)
      )
        this.changed(ref.id);
    });
    this.remoteStreams.set(ref.id, stream);
    void stream.ready.catch((e) => {
      this.remoteStreams.delete(ref.id);
      console.error(e);
    });
  }

  constructor(
    changed: (id?: string) => void,
    onStop: (agent: string) => void,
    configs: Settings[],
  ) {
    this.configs = configs;
    this.onStop = onStop;
    this.changed = changed;
    const pid = JSON.parse(readFileSync(join(daemonHome, "paseo.pid"), "utf8"));
    if (!pid.ownerEndpoint) throw Error("Paseo local owner endpoint required");
    this.connection = createHostClient(pid.ownerEndpoint, {
      clientId: "ompaseo",
      clientType: "cli",
    });
    this.local = createPaseoApi(this.connection);
    this.ready = this.connection.connect().then(() => {
      const hosts = this.local.hosts.observe();
      hosts.subscribe({
        snapshot: () => changed(),
        update: () => changed(),
        error: console.error,
      });
    });
    void this.ready.catch(console.error);
  }

  private async scope(host: string) {
    await this.ready;
    let current = this.scopes.get(host);
    if (!current) {
      current = this.open(host);
      this.scopes.set(host, current);
      void current.catch(() => this.scopes.delete(host));
    }
    return current;
  }

  private async open(host: string) {
    const api =
      host === "local" ? this.local : await this.local.hosts.client(host);
    try {
      const { subscription } = await api.agents.list({
        includeBackground: true,
        subscribe: {},
        page: { limit: 200 },
      });
      subscription.subscribe({
        snapshot: () => this.changed(),
        update: (message) => {
          if (message.type !== "agent_update") return;
          const p = message.payload;
          this.changed(p.kind === "remove" ? p.agentId : p.agent.id);
        },
        error: console.error,
      });
      return api;
    } catch (e) {
      if (api !== this.local) await api.dispose();
      throw e;
    }
  }

  // The high-level hosts.client API does not expose file explorer requests.
  async withFiles<T>(
    host: string,
    read: (client: ReturnType<typeof createHostClient>) => Promise<T>,
  ): Promise<T> {
    await this.ready;
    if (host === "local") return read(this.connection);
    const clientId = randomUUID();
    const client = createHostClient("ws://routed-host/ws", {
      clientId,
      clientType: "cli",
      transportFactory: createHostChannelTransport(
        this.connection,
        host,
        clientId,
        null,
      ),
      reconnect: { enabled: false },
    });
    try {
      await client.connect();
      return await read(client);
    } finally {
      await client.close();
    }
  }

  async hosts() {
    await this.ready;
    return (await this.local.hosts.list()).hosts.flatMap((h) =>
      h.serverId ? [{ host: h.serverId, label: h.label ?? h.serverId }] : [],
    );
  }

  async resolveAgents(g: Goal) {
    const api = await this.scope(g.target.host);
    const catalog = await api.providers.waitForReady({ cwd: g.target.cwd });
    const { agents, error } = teamSettings(
      agentProviders(catalog.entries),
      g.config,
      g.agents,
    );
    if (error) throw Error(error);
    return agents;
  }

  async createWorkspace(g: Goal) {
    if (!g.workspaceSource) throw Error("Missing goal workspace source");
    const api = await this.scope(g.target.host);
    const summary = g.request.replace(/\s+/g, " ").trim();
    const workspace = await api.workspaces.create({
      source: g.workspaceSource,
      title: summary.length > 80 ? summary.slice(0, 79) + "…" : summary,
      background: false,
      metadata: { "ompaseo.goal": g.id },
      idempotencyKey: g.id,
    });
    const cwd = workspace.directory;
    if (
      !cwd ||
      workspace.metadata?.["ompaseo.goal"] !== g.id ||
      (g.workspaceSource.kind === "directory"
        ? cwd !== g.workspaceSource.path
        : cwd === g.workspaceSource.cwd ||
          workspace.current()?.workspaceKind !== "worktree") ||
      targetFor({ host: g.target.host, cwd }, this.configs).cwd !== cwd
    )
      throw Error("Paseo returned an unexpected workspace for this goal.");
    const repositories =
      g.target.host === "local" && !g.repositories
        ? await baseline(cwd)
        : undefined;
    return { id: workspace.id, cwd, repositories };
  }

  async observe(g: Goal): Promise<Observation> {
    const view: Observation = { agents: {}, active: [], tree: "" };
    try {
      const rows = new Map<string, { row: PaseoAgent; api: PaseoApi }>();
      if (g.target.host !== "local") {
        const info = (await this.local.hosts.list()).hosts.find(
          (h) => h.serverId === g.target.host,
        );
        if (info?.status !== "online")
          throw Error("Connected host " + (info?.status ?? "unavailable"));
      }
      if (!g.turns.length) return view;
      for (const host of new Set([
        g.target.host,
        ...g.turns.map((t) => t.host),
      ])) {
        const api = await this.scope(host);
        for (const row of await directory(api)) {
          if (rows.has(row.id) && rows.get(row.id)?.api !== api)
            throw Error("Duplicate agent ID across hosts");
          rows.set(row.id, { row, api });
        }
      }
      const roots = new Set(g.turns.map((t) => t.agent));
      const ids = descendants(
        roots,
        [...rows.values()].map((e) => e.row),
      );
      const pending = g.turns.filter(
        (t) => t.phase === "queued" || t.phase === "sent",
      );
      for (const id of ids) {
        const turn = pending.find((t) => t.agent === id);
        const owner = g.turns.find((t) => t.agent === id);
        let entry = rows.get(id);
        // A page boundary can move during discovery. Confirm absence before replacing a session.
        const waiting = g.tasks.some(
          (task) => task.owner === id && task.status === "waiting",
        );
        if (!entry && owner && (turn || g.coordinator === id || waiting)) {
          const api = await this.scope(owner.host);
          const found = await api.agents.ref(id).refresh();
          if (found?.agent.archivedAt) {
            view.stalled = "Agent archived. Restore it before resuming: " + id;
            return view;
          }
          if (found) entry = { row: found.agent, api };
        }
        if (!entry) continue;
        const { row, api } = entry;
        const target = owner && agentTarget(g, owner.role);
        if (
          target &&
          (row.metadata?.["ompaseo.goal"] !== g.id ||
            (target.workspaceId && row.workspaceId !== target.workspaceId) ||
            row.cwd !== target.cwd)
        ) {
          view.stalled =
            "Unexpected agent identity or workspace. Inspect " + id;
          return view;
        }
        const ref = api.agents.ref(row);
        if (api !== this.local && turn) this.watchRemote(ref);
        else if (!turn && this.remoteStreams.has(id)) {
          this.remoteStreams.get(id)!();
          this.remoteStreams.delete(id);
        }
        let busy = running(row);
        if (row.pendingPermissions.length)
          view.permission =
            "Resolve the permission request in agent " + id + " to continue.";
        const details = {
          busy,
          delivered: false,
          workspaceId: row.workspaceId ?? undefined,
          failed: row.status === "error",
        };
        view.agents[id] = details;
        if (turn || waiting || id === g.coordinator || !roots.has(id)) {
          const queue = await ref.queue.list();
          if (queue.held) view.stalled = "Agent queue held by user: " + id;
          busy ||= queue.items.length > 0;
          details.busy = busy;
          if (turn) {
            const result =
              queue.items.some((item) => item.id === turn.id) ||
              (busy && turn.phase === "sent")
                ? { delivered: true }
                : await receipt(ref, turn.id, busy ? undefined : row.lastUsage);
            view.agents[turn.id] = { ...details, ...result };
          }
        }
        if (busy) {
          if (
            turn?.role !== "verifier" &&
            !g.turns.some((t) => t.agent === id && t.role === "verifier")
          )
            view.active.push(row.title || id);
          if (Date.now() - Date.parse(row.updatedAt) > g.config.silentMs) {
            const page = await ref.timeline.refetch({
              direction: "tail",
              limit: 1,
            });
            const marker = row.updatedAt + "/" + page.window.maxSeq;
            if (
              this.silent.get(id) === marker &&
              page.agent &&
              running(page.agent)
            )
              view.stalled = "No activity on two liveness checks for " + id;
            this.silent.set(id, marker);
          } else this.silent.delete(id);
        }
      }
      if (
        !view.active.length &&
        g.coordinator &&
        !view.permission &&
        !view.stalled
      )
        view.tree =
          g.target.host === "local"
            ? () => checkoutDigest(g)
            : "remote:" + g.target.host;
      return view;
    } catch (error) {
      return {
        ...view,
        unknown: "Unable to reconcile " + g.target.host + ": " + String(error),
      };
    }
  }

  async rewind(g: Goal) {
    if (!g.coordinator) return false;
    const api = await this.scope(agentTarget(g, "coordinator").host);
    return rewindCoordinator(g, api.agents.ref(g.coordinator));
  }

  async send(g: Goal, t: Turn) {
    const api = await this.scope(t.host);
    const text = t.message ?? prompt(g, t);
    if (!t.first) {
      const ref = api.agents.ref(t.agent);
      await ref.send(text, { messageId: t.id, activeTurnBehavior: "queue" });
      return g.turns.find((origin) => origin.id === t.agent)?.workspaceId;
    }
    // Local parent attribution overrides cwd on 0.22.4. Link workers via goal and attempt IDs.
    const options: PaseoWorkspaceAgentCreateOptions = {
      agentId: t.agent,
      idempotencyKey: t.id,
      clientMessageId: t.id,
      prompt: text,
      title: agentTitle(g, t),
      metadata: { "ompaseo.goal": g.id, "ompaseo.role": t.role },
      config: launchConfig(g, t.role),
    };
    const { cwd, workspaceId } = agentTarget(g, t.role);
    const workspace = workspaceId ? api.workspaces.ref(workspaceId) : undefined;
    if (workspace) {
      const current = await workspace.refresh();
      if (!current || current.archivingAt || current.workspaceDirectory !== cwd)
        throw Error("The goal workspace is unavailable or has moved.");
      if (current.setupStatus && current.setupStatus !== "completed")
        throw Error(
          "Workspace setup is " +
            current.setupStatus +
            ". Waiting for completion.",
        );
    }
    const handle = workspace
      ? await workspace.agents.create(options)
      : await api.agents.create({ ...options, cwd });
    if (t.host !== "local") this.watchRemote(handle);
    if (handle.id !== t.agent)
      throw Error("Host ignored caller-selected agent ID");
    if (
      handle.cwd !== cwd ||
      (workspace && handle.workspaceId !== workspace.id)
    )
      throw Error("Unexpected agent workspace");
    return handle.workspaceId ?? undefined;
  }

  async stop(host: string, id: string) {
    const api = await this.scope(host);
    const ref = api.agents.ref(id);
    this.remoteStreams.get(id)?.();
    this.remoteStreams.delete(id);
    const agent = await ref.refresh();
    if (!agent || agent.agent.archivedAt) return;
    if (host === "local") {
      if (running(agent.agent) || agent.agent.pendingPermissions.length)
        await this.connection.cancelAgent(id);
    } else if (running(agent.agent)) await ref.archive();
  }

  async close() {
    await this.local.dispose();
    await this.connection.close();
  }
}
