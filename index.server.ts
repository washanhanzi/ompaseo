import type { PluginServerContext } from "@getpaseo/plugin/server";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  directories,
  inbox,
  control,
  dispatch,
  goalDrafts,
  goalDetails,
  goalEvidence,
  goalHistory,
  rolePreferences,
  type Board,
} from "./shared/inbox.ts";
import { Engine, Store } from "./server/engine.ts";
import { baseline } from "./server/repositories.ts";
import { homes, project, root, targetFor } from "./server/home.ts";
import { browse, selectedTarget } from "./server/directories.ts";
import {
  detailPage,
  activeGoals,
  historyPage,
  evidencePage,
} from "./server/inbox.ts";
import { newGoal } from "./server/model.ts";
import { registerTools } from "./server/tools.ts";
import { Paseo } from "./server/paseo.ts";

export default function contribute(server: PluginServerContext) {
  server.registerSettings(rolePreferences);
  server.registerSettings(goalDrafts);
  const configs = homes();
  const listeners = new Set<(data: Board) => Promise<void>>();
  const timers = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; due: number }
  >();
  const polling = new Set<string>();
  const dirty = new Set<string>();
  const errors = new Map<string, string>();
  let closed = false;
  let hosts: Board["hosts"] = [{ host: "local", label: "This daemon" }];
  const adapter = new Paseo(changed, stopped, configs);
  const engine = new Engine(
    new Store(join(root, "state")),
    adapter,
    Date.now,
    (g) => {
      try {
        project(g);
      } catch (e) {
        console.error("Cannot mirror goal records", g.id, e);
      }
      broadcast();
    },
  );

  registerTools(server, engine, schedule);

  function board(): Board {
    return {
      homes: configs.map(({ name, coordinator, worker, verifier }) => ({
        name,
        coordinator,
        worker,
        verifier,
      })),
      hosts,
      ...activeGoals(engine.goals.values(), hosts, errors),
    };
  }

  function broadcast() {
    if (!listeners.size) return;
    const data = board();
    for (const push of listeners) void push(data).catch(console.error);
  }

  function schedule(id: string, delay = 250) {
    if (closed) return;
    const g = engine.goals.get(id);
    if (
      !g ||
      g.status === "DONE" ||
      g.status === "PAUSED" ||
      (g.status === "CANCELLED" &&
        !g.stops.length &&
        (!g.repositories || g.cancellation))
    )
      return;
    // Keep the earliest deadline even when a host streams continuous changes.
    const due = Date.now() + delay;
    const pending = timers.get(id);
    if (pending && pending.due <= due) return;
    clearTimeout(pending?.timer);
    const timer = setTimeout(async () => {
      timers.delete(id);
      if (polling.has(id)) {
        dirty.add(id);
        return;
      }
      polling.add(id);
      try {
        await run(id);
      } finally {
        polling.delete(id);
        if (dirty.delete(id)) schedule(id, 0);
      }
    }, delay);
    timers.set(id, { timer, due });
  }

  async function run(id: string, action?: Parameters<Engine["run"]>[1]) {
    try {
      await engine.run(id, action);
      if (errors.delete(id)) broadcast();
      const g = engine.goals.get(id)!;
      if (
        g.status === "WAITING" &&
        g.quietSince !== undefined &&
        !g.activeReview
      )
        schedule(
          id,
          Math.max(250, g.quietSince + g.config.settleMs - Date.now()),
        );
      if (g.status === "WAITING" && g.wake && g.wake.at > Date.now())
        schedule(id, Math.max(250, Math.min(30000, g.wake.at - Date.now())));
    } catch (error) {
      errors.set(id, String(error));
      broadcast();
      console.error(id, error);
      if (action) throw error;
    }
  }

  function changed(agent?: string) {
    if (closed) return;
    if (!agent)
      void adapter
        .hosts()
        .then((remote) => {
          hosts = [hosts[0], ...remote];
          broadcast();
        })
        .catch(console.error);
    for (const g of engine.goals.values()) {
      if (!agent || g.turns.some((t) => t.agent === agent)) schedule(g.id);
    }
  }

  server.handle(inbox, (_, { push }) => {
    listeners.add(push);
    void push(board()).catch(console.error);
    return () => {
      listeners.delete(push);
    };
  });
  server.handle(goalHistory, ({ offset }) =>
    historyPage(engine.goals.values(), hosts, errors, offset),
  );
  server.handle(goalDetails, ({ id, revision, offset, section }) =>
    detailPage(engine.goals.get(id), revision, offset, section),
  );
  server.handle(goalEvidence, ({ id, revision, offset }) =>
    evidencePage(engine.goals.get(id), revision, offset),
  );
  server.handle(directories, async ({ host, cwd }) => {
    if (!hosts.some((h) => h.host === host))
      throw Error("Host unavailable. Choose another host.");
    return adapter.withFiles(host, (files) =>
      browse(files, host, cwd, configs),
    );
  });
  server.handle(dispatch, async (input) => {
    const config = configs.find((c) => c.name === input.name);
    if (!config || !hosts.some((h) => h.host === input.host))
      throw Error("Unknown home or host");
    const target = await adapter.withFiles(input.host, async (files) => {
      const target = await selectedTarget(
        files,
        input.host,
        input.cwd,
        configs,
      );
      if (input.mode === "worktree") {
        const checkout = await files.getCheckoutStatus(target.cwd);
        if (!checkout.isGit)
          throw Error(
            "New worktree requires a Git repository. Choose a Git checkout or use Existing folder.",
          );
      }
      return target;
    });
    const g = newGoal(
      randomUUID(),
      input.request,
      config,
      target,
      input.mode,
      input.agents,
    );
    if (
      input.repositories?.length &&
      (target.host !== "local" || input.mode !== "directory")
    )
      throw Error("Additional Git roots require an existing local directory.");
    if (target.host === "local" && input.mode === "directory") {
      const others = input.repositories?.map(
        (cwd) => targetFor({ host: "local", cwd }, configs).cwd,
      );
      g.repositories = await baseline(target.cwd, others);
    }
    g.agents = await adapter.resolveAgents(g);
    engine.add(g);
    schedule(g.id);
    return g.id;
  });
  server.handle(control, async ({ id, action }) => {
    if (!engine.goals.has(id)) throw Error("Unknown goal");
    clearTimeout(timers.get(id)?.timer);
    timers.delete(id);
    await run(id, action);
    return true;
  });
  function stopped(id: string) {
    if (closed) return;
    for (const g of engine.goals.values())
      if (
        g.turns.some(
          (t) => t.agent === id && (t.phase === "sent" || t.phase === "queued"),
        )
      )
        void run(g.id, { type: "pause" }).catch(console.error);
  }
  server.addHook("agent.turn.after", async ({ agent, outcome }) => {
    if (outcome.kind === "canceled") stopped(agent.id);
    else changed(agent.id);
  });

  for (const g of engine.goals.values())
    try {
      project(g);
    } catch (e) {
      console.error("Cannot mirror goal records", g.id, e);
    }
  changed();
  const timer = setInterval(() => {
    for (const g of engine.goals.values()) schedule(g.id);
  }, 30000);
  return async () => {
    closed = true;
    clearInterval(timer);
    for (const { timer } of timers.values()) clearTimeout(timer);
    await adapter.close().catch(console.error);
  };
}
