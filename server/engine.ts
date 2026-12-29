import {
  mkdirSync,
  openSync,
  closeSync,
  fsyncSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { cancellationReport, type Repository } from "./repositories.ts";
import { recordUsage } from "./usage.ts";
import { reduce } from "./reduce.ts";
import type { Goal, Observation, Turn, Control, Event } from "./model.ts";
import { recordLookup } from "./lookup.ts";
import type { Inspect } from "../shared/messages.ts";
import { normalizeGoal } from "./model.ts";

export interface Adapter {
  createWorkspace(
    goal: Goal,
  ): Promise<{ id: string; cwd: string; repositories?: Repository[] }>;
  observe(goal: Goal): Promise<Observation>;
  rewind?(goal: Goal): Promise<boolean>;
  send(goal: Goal, turn: Turn): Promise<string | undefined>;
  stop(host: string, agent: string): Promise<void>;
}

export function atomic(path: string, value: string) {
  const temp = path + "." + randomUUID() + ".tmp";
  const fd = openSync(temp, "wx", 0o600);
  try {
    writeFileSync(fd, value);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, path);
  const parent = openSync(dirname(path), "r");
  try {
    fsyncSync(parent);
  } finally {
    closeSync(parent);
  }
}

export class Store {
  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  load(): Goal[] {
    return readdirSync(this.dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(readFileSync(join(this.dir, f), "utf8")));
  }
  save(g: Goal) {
    atomic(join(this.dir, g.id + ".json"), JSON.stringify(g));
  }
}

export class Engine {
  readonly goals = new Map<string, Goal>();
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly controls = new Map<string, number>();
  private readonly adapter: Adapter;
  private readonly store: Store;
  private readonly clock: () => number;
  private readonly changed: (goal: Goal) => void;
  constructor(
    store: Store,
    adapter: Adapter,
    clock = Date.now,
    changed: (goal: Goal) => void = () => {},
  ) {
    this.store = store;
    this.adapter = adapter;
    this.clock = clock;
    this.changed = changed;
    for (const g of store.load()) {
      normalizeGoal(g);
      this.goals.set(g.id, g);
    }
  }

  add(g: Goal) {
    if (this.goals.has(g.id)) throw Error("Duplicate goal");
    g.createdAt = this.clock();
    this.save(g);
  }

  private save(g: Goal) {
    this.store.save(g);
    this.goals.set(g.id, g);
    this.changed(g);
  }

  run(id: string, control?: Control) {
    if (control) this.controls.set(id, (this.controls.get(id) ?? 0) + 1);
    return this.serial(id, () => this.step(id, control));
  }

  // A tool call persists its event without waiting on provider I/O or the
  // answer. Reconciliation can then deliver through the normal durable outbox.
  message(id: string, event: Extract<Event, { type: "ask" | "reply" }>) {
    return this.serial(id, () => {
      const current = this.goals.get(id);
      if (!current) throw Error("Unknown goal");
      const { state, question } = reduce(current, event);
      if (!question) throw Error("Inactive question");
      this.save(state);
      return question;
    });
  }

  inspect(id: string, turnId: string, input: Inspect) {
    return this.serial(id, () => {
      const g = this.goals.get(id);
      const turn = g?.turns.find((t) => t.id === turnId);
      if (
        !g ||
        !turn ||
        turn.agent !== g.coordinator ||
        turn.revision !== g.revision ||
        !["queued", "sent"].includes(turn.phase) ||
        ["BLOCKED", "PAUSED", "CANCELLED", "DONE"].includes(g.status)
      )
        throw Error("Inactive coordinator turn");
      const next = { ...g, lookups: { ...g.lookups } };
      const text = recordLookup(next, input);
      this.save(next);
      return text;
    });
  }

  private serial<T>(id: string, run: () => T | Promise<T>) {
    const previous = this.locks.get(id);
    const next = (previous ?? Promise.resolve()).catch(() => {}).then(run);
    this.locks.set(id, next);
    return next.finally(() => {
      if (this.locks.get(id) === next) this.locks.delete(id);
    });
  }

  private async step(id: string, control?: Control) {
    if (control) {
      const remaining = this.controls.get(id)! - 1;
      if (remaining) this.controls.set(id, remaining);
      else this.controls.delete(id);
    }
    const current = this.goals.get(id);
    if (!current) throw Error("Unknown goal");
    let goal: Goal = current;
    const apply = (event: Event) => {
      const { state, effects } = reduce(goal, event);
      if (state !== goal && JSON.stringify(goal) !== JSON.stringify(state)) {
        recordUsage(
          goal,
          state,
          event,
          event.type === "observe" ? event.now : this.clock(),
        );
        this.save(state);
      }
      goal = state;
      return effects;
    };
    if (control) apply(control);
    if (goal.status === "PAUSED" || goal.status === "DONE") return;
    // Persist the workspace ID before queueing any turn, including after a restart.
    if (
      goal.workspaceSource &&
      !goal.target.workspaceId &&
      goal.status !== "CANCELLED"
    ) {
      if (this.controls.has(id)) return;
      const workspace = await this.adapter.createWorkspace(goal);
      apply({ type: "workspace", ...workspace });
      if (this.controls.has(id)) return;
    }
    const view =
      goal.status === "CANCELLED"
        ? { agents: {}, active: [], tree: "" }
        : await this.adapter.observe(goal);
    // A stop or amendment that arrived during I/O wins over the old observation.
    if (this.controls.has(id)) return;
    const now = this.clock();
    let effects = apply({ type: "observe", view, now });
    const request = effects[0];
    if (request?.type === "readTree") {
      let result: Observation;
      try {
        result = { ...view, tree: await request.read() };
      } catch (error) {
        result = {
          ...view,
          unknown: "Unable to fingerprint checkout: " + String(error),
        };
      }
      if (this.controls.has(id)) return;
      effects = apply({ type: "observe", view: result, now });
    }
    for (const effect of effects) {
      if (effect.type === "stop") {
        await this.adapter.stop(effect.host, effect.agent);
        apply({ type: "stop", agent: effect.agent });
      } else if (effect.type === "send") {
        if (this.controls.has(id)) return;
        let turn = effect.turn;
        // A fresh agent is already durable. Only try rewind when first
        // creating this outbox entry. After a crash never rewind a retry.
        if (
          turn.rotated &&
          current.coordinator &&
          this.adapter.rewind &&
          !current.turns.some((t) => t.id === turn.id)
        ) {
          const reused = await this.adapter
            .rewind({ ...goal, coordinator: current.coordinator })
            .catch(() => false);
          if (reused) {
            turn = { ...turn, agent: current.coordinator, first: false };
            goal = {
              ...goal,
              coordinator: turn.agent,
              turns: goal.turns.map((t) => (t.id === turn.id ? turn : t)),
            };
            this.save(goal);
          }
          if (this.controls.has(id)) return;
        }
        const workspaceId = await this.adapter.send(goal, turn);
        apply({ type: "ack", id: turn.id, workspaceId });
      }
    }
    if (
      goal.status === "CANCELLED" &&
      goal.repositories &&
      !goal.cancellation &&
      !goal.stops.length
    ) {
      this.save({ ...goal, cancellation: await cancellationReport(goal) });
    }
  }
}
