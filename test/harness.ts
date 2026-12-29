import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine, Store, type Adapter } from "../server/engine.ts";
import {
  newGoal,
  settings,
  type Observation,
  type Turn,
  type Goal,
  type Control,
} from "../server/model.ts";

export const task = {
  task: "build",
  brief: "add greeting",
  scope: "hello.txt",
  checks: "inspect",
  skills: "none",
};
export const proof = {
  criterion: "greeting",
  path: "hello.txt",
  revision: "r2",
  check: "cat hello.txt",
};
export const gap = {
  criterion: "greeting",
  evidence: "no file",
  gap: "missing",
  next_action: "create it",
};
export const reject = { verdict: "REWORK", findings: [gap], question: null };
export const pass = {
  verdict: "PASS",
  findings: [{ criterion: "greeting", evidence: "hello.txt at r2" }],
  question: null,
};

export class Fake implements Adapter {
  sent: Turn[] = [];
  stopped: string[] = [];
  view: Observation = { agents: {}, active: [], tree: "initial" };
  crash = false;
  async createWorkspace(g: Goal) {
    return { id: "workspace", cwd: g.target.cwd };
  }
  async observe() {
    return structuredClone(this.view);
  }
  async send(_: Goal, t: Turn) {
    this.sent.push(t);
    this.view.agents[t.id] = this.view.agents[t.agent] = {
      delivered: true,
      busy: true,
    };
    if (this.crash) throw Error("crash after dispatch");
    return "workspace";
  }
  async stop(_: string, id: string) {
    this.stopped.push(id);
  }
  finish(output?: unknown, t = this.sent.at(-1)!) {
    this.view.agents[t.id] = this.view.agents[t.agent] = {
      delivered: true,
      busy: false,
      output,
    };
  }
}

export function setup(
  t: import("node:test").TestContext,
  mode: "directory" | "worktree" = "directory",
) {
  const dir = mkdtempSync(join(tmpdir(), "ompaseo-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = new Fake();
  let time = 0;
  const start = () => new Engine(new Store(dir), fake, () => time);
  let engine = start();
  engine.add(
    newGoal(
      "g",
      "greeting",
      settings.parse({ name: "test", home: dir, settleMs: 10 }),
      { host: "srv_windows", cwd: "C:\\work" },
      mode,
    ),
  );
  const tick = (control?: Control) => engine.run("g", control);
  const settle = async () => {
    await tick();
    time += 11;
    await tick();
  };
  return {
    fake,
    engine: () => engine,
    tick,
    settle,
    advance: (ms: number) => {
      time += ms;
    },
    restart: () => {
      engine = start();
    },
    goal: () => engine.goals.get("g")!,
  };
}

export const regression = {
  findingId: "F1",
  reproduction: "hello.txt was absent",
  result: "hello.txt contains HELLO",
  preservation: "Existing proof.txt unchanged",
};
export function resolvedPass(evidenceId: string) {
  return {
    ...pass,
    resolutions: [
      {
        id: "F1",
        evidenceId,
        verification: "Compared greeting bytes and unchanged proof",
      },
    ],
  };
}
