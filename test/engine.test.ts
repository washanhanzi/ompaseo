import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPrompt } from "../client/timeline.ts";
import { usageReport } from "../server/usage.ts";
import { Engine, Store, type Adapter } from "../server/engine.ts";
import {
  agentTarget,
  newGoal,
  settings,
  type Observation,
  type Turn,
  type Goal,
  type Control,
} from "../server/model.ts";

const task = {
  task: "build",
  brief: "add greeting",
  scope: "hello.txt",
  checks: "inspect",
  skills: "none",
};
const proof = {
  criterion: "greeting",
  path: "hello.txt",
  revision: "r2",
  check: "cat hello.txt",
};
const gap = {
  criterion: "greeting",
  evidence: "no file",
  gap: "missing",
  next_action: "create it",
};
const reject = { verdict: "REWORK", findings: [gap], question: null };
const pass = {
  verdict: "PASS",
  findings: [{ criterion: "greeting", evidence: "hello.txt at r2" }],
  question: null,
};

class Fake implements Adapter {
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

function setup(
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

test("quiet coordinator gets rework, reuses session, fixes gap and passes a fresh review", async (t) => {
  const { fake, tick, settle, goal, restart } = setup(t);
  await tick();
  fake.finish({ jobs: [task] });
  await tick();
  fake.finish({ summary: "done", evidence: [] });
  await tick();
  assert.match(fake.sent.at(-1)!.instruction, /done/);
  fake.finish();
  await settle();
  assert.equal(goal().status, "VERIFYING");
  fake.finish(reject);
  restart();
  await tick();
  assert.match(fake.sent.at(-1)!.instruction, /create it/);
  fake.finish({ jobs: [task] });
  await tick();
  fake.finish({ summary: "fixed", evidence: [proof] });
  await tick();
  fake.finish({ ready: true });
  await tick();
  fake.finish(pass);
  await tick();
  assert.equal(goal().status, "DONE");
  assert.deepEqual(
    fake.sent.map((x) => x.role),
    [
      "coordinator",
      "worker",
      "coordinator",
      "verifier",
      "coordinator",
      "worker",
      "coordinator",
      "verifier",
    ],
  );
  assert.equal(
    new Set(
      fake.sent.filter((x) => x.role === "coordinator").map((x) => x.agent),
    ).size,
    1,
  );
  assert.notEqual(fake.sent[3].agent, fake.sent[7].agent);
  assert.equal(goal().reviews[0].snapshot.evidence.length, 0);
});

test("workers receive only their assignment and the verifier gets current evidence without plan history", async (t) => {
  const { fake, tick, goal } = setup(t);
  goal().request = "Build both features";
  await tick({ type: "amend", text: "Sign the release" });
  fake.finish({
    criteria: ["greeting", "signed release"],
    decision: "internal planning note",
    jobs: [{ ...task, criteria: ["greeting"] }],
    evidence: [
      { ...proof, criterion: "old criterion", check: "obsolete check" },
    ],
  });
  await tick();
  const worker = fake.sent[1].message!;
  assert.doesNotMatch(
    worker,
    /Build both|Sign the release|signed release|planning note|obsolete check/,
  );
  assert.ok(readPrompt(worker)?.details.some((d) => d.text === "greeting"));
  fake.finish({ summary: "worker summary", evidence: [proof] });
  await tick();
  const update = fake.sent[2].message!;
  assert.doesNotMatch(
    update,
    /Build both|Sign the release|signed release|planning note|obsolete check|add greeting/,
  );
  assert.equal(readPrompt(update)?.body, "worker summary");
  assert.match(update, /cat hello.txt/);
  fake.finish({ ready: true });
  await tick();
  const review = fake.sent[3].message!;
  assert.match(review, /Build both features/);
  assert.match(review, /Sign the release/);
  assert.match(review, /signed release/);
  assert.match(review, /cat hello.txt/);
  assert.doesNotMatch(review, /planning note|worker summary|obsolete check/);
  assert.equal(goal().evidence.length, 2);
});

test("parallel reports survive restart and wake the coordinator once without replaying old results", async (t) => {
  const { tick, fake, restart } = setup(t);
  await tick();
  fake.finish({ jobs: [task, { ...task, task: "inspect" }] });
  await tick();
  fake.finish({ summary: "first finished", evidence: [proof] }, fake.sent[1]);
  await tick();
  restart();
  await tick();
  assert.equal(fake.sent.length, 3);
  fake.finish({ summary: "second finished", evidence: [] }, fake.sent[2]);
  await tick();
  const batch = readPrompt(fake.sent[3].message!)!;
  assert.match(batch.body, /first finished/);
  assert.match(batch.body, /second finished/);
  assert.ok(batch.details.some((d) => d.text.includes(proof.check)));
  fake.finish({ jobs: [task] });
  await tick();
  fake.finish({ summary: "next round", evidence: [] });
  await tick();
  const latest = fake.sent.at(-1)!.message!;
  assert.match(latest, /next round/);
  assert.doesNotMatch(latest, /first finished|second finished|cat hello.txt/);
});

test("an amendment reaches the coordinator with buffered reports while another worker is busy", async (t) => {
  const { tick, fake } = setup(t);
  await tick();
  fake.finish({ jobs: [task, { ...task, task: "inspect" }] });
  await tick();
  fake.finish({ summary: "already done", evidence: [proof] }, fake.sent[1]);
  await tick();
  await tick({ type: "amend", text: "Change the target" });
  const latest = fake.sent.at(-1)!;
  assert.equal(latest.role, "coordinator");
  assert.match(latest.message!, /Change the target/);
  assert.match(latest.message!, /already done/);
});

test("lost worker receipt, offline restart and concurrent callbacks never dispatch a duplicate", async (t) => {
  const { fake, tick, restart, goal, settle } = setup(t);
  await tick();
  fake.finish({ jobs: [task] });
  fake.crash = true;
  await assert.rejects(tick(), /crash/);
  fake.crash = false;
  restart();
  fake.view.unknown = "offline";
  await settle();
  assert.equal(goal().attempts[0].status, "unknown");
  fake.view.unknown = undefined;
  await Promise.all([tick(), tick(), tick()]);
  assert.equal(goal().attempts[0].status, "running");
  assert.equal(fake.sent.length, 2);
  fake.finish({ summary: "finished", evidence: [] });
  await Promise.all([tick(), tick()]);
  assert.equal(fake.sent.length, 3);
});

test("a live grandchild and future check defer empty-plan review, due check wakes once", async (t) => {
  const { fake, tick, settle, advance } = setup(t);
  await tick();
  fake.finish({ wake: { reason: "CI", seconds: 1 } });
  await settle();
  assert.equal(fake.sent.length, 1);
  advance(1000);
  await tick();
  await tick();
  assert.match(fake.sent[1].instruction, /CI/);
  fake.finish();
  fake.view.active = ["grandchild"];
  await settle();
  assert.equal(fake.sent.length, 2);
  fake.view.active = [];
  await settle();
  assert.equal(fake.sent[2].role, "verifier");
});

test("identical rework reuses findings, then pauses even across restart", async (t) => {
  const { fake, tick, settle, goal, restart } = setup(t);
  await tick();
  fake.finish();
  await settle();
  fake.finish(reject);
  await tick();
  for (let i = 0; i < 2; i++) {
    fake.finish({ decision: "chatter " + i });
    restart();
    await settle();
  }
  assert.equal(goal().status, "PAUSED");
  assert.equal(goal().reviews.length, 1);
  assert.equal(goal().stalls, 2);
});

for (const mode of ["amend", "pause", "cancel", "edit", "work"] as const)
  test("a PASS cannot close a goal after " + mode, async (t) => {
    const { fake, tick, goal, settle, restart } = setup(t);
    await tick();
    fake.finish({ evidence: [proof] });
    await settle();
    fake.finish(pass);
    if (mode === "edit") fake.view.tree = "modified";
    else if (mode === "work") fake.view.active = ["new worker"];
    else if (mode === "amend")
      await tick({ type: "amend", text: "new requirement" });
    else await tick({ type: mode });
    restart();
    await tick();
    assert.notEqual(goal().status, "DONE");
    assert.ok(goal().reviews[0].invalid);
    if (mode === "cancel") assert.ok(fake.stopped.includes(fake.sent[1].agent));
  });

test("invalid or unevidenced PASS retries, concrete blocker waits for an answer", async (t) => {
  const { fake, tick, goal, settle } = setup(t);
  await tick();
  fake.finish();
  await settle();
  for (const output of [undefined, pass]) {
    fake.finish(output);
    await tick();
    await settle();
    assert.equal(goal().status, "VERIFYING");
  }
  fake.finish({
    verdict: "NEEDS_USER",
    findings: [gap],
    question: "Which account?",
    dependency: "signing account",
    why_blocked: "Owner access required",
  });
  await settle();
  assert.equal(goal().status, "BLOCKED");
  await tick({ type: "answer", text: "Use staging" });
  assert.match(fake.sent.at(-1)!.instruction, /Use staging/);
  assert.match(fake.sent.at(-1)!.instruction, /Which account/);
});

test("a lost coordinator is reconstructed with live worker references", async (t) => {
  const { fake, tick, goal } = setup(t);
  await tick();
  fake.finish({
    jobs: [task],
    decision: "reuse existing file",
    evidence: [proof],
  });
  await tick();
  delete fake.view.agents[fake.sent[0].agent];
  await tick();
  assert.notEqual(goal().coordinator, fake.sent[0].agent);
  const recovered = fake.sent.at(-1)!.message!;
  assert.match(recovered, /reuse existing file/);
  assert.match(recovered, /cat hello.txt/);
  assert.ok(recovered.includes(fake.sent[1].agent));
  assert.equal(goal().attempts[0].agent, fake.sent[1].agent);
  assert.equal(fake.sent.at(-1)!.role, "coordinator");
});

test("user stop and silent runtime suppress starts until explicitly resumed", async (t) => {
  const { fake, tick, goal, settle } = setup(t);
  await tick();
  fake.view.agents[fake.sent[0].agent].stopped = true;
  await settle();
  assert.equal(goal().status, "PAUSED");
  assert.equal(fake.sent.length, 1);
  fake.finish();
  await tick({ type: "resume" });
  assert.equal(fake.sent.length, 2);
  fake.view.stalled = "No activity on second probe";
  await settle();
  assert.equal(goal().status, "PAUSED");
});

test("permission requests wait for resolution before waking a coordinator", async (t) => {
  const { fake, tick, settle, goal } = setup(t);
  await tick();
  fake.finish();
  fake.view.permission = "Approve operation in worker?";
  await settle();
  assert.equal(goal().status, "BLOCKED");
  fake.view.permission = undefined;
  await tick();
  assert.equal(fake.sent.length, 2);
  assert.match(fake.sent[1].instruction, /Permission/);
});

test("mixed reviews forward only actionable gaps and contradictory PASS cannot close", async (t) => {
  const { fake, tick, goal, settle } = setup(t);
  await tick();
  fake.finish({ evidence: [proof] });
  await settle();
  fake.finish({ ...pass, findings: [gap] });
  await tick();
  assert.notEqual(goal().status, "DONE");
  await settle();
  fake.finish({
    ...reject,
    findings: [
      {
        criterion: "other",
        evidence: "already satisfied",
        gap: null,
        next_action: null,
      },
      gap,
    ],
  });
  await tick();
  assert.equal(fake.sent.at(-1)!.role, "coordinator");
  assert.doesNotMatch(fake.sent.at(-1)!.instruction, /already satisfied/);
  assert.match(fake.sent.at(-1)!.instruction, /create it/);
});

test("a crash after a coordinator wake is recovered using its message ID", async (t) => {
  const { fake, tick, restart } = setup(t);
  await tick();
  fake.finish({ jobs: [task] });
  await tick();
  fake.finish({ summary: "ok", evidence: [proof] });
  fake.crash = true;
  await assert.rejects(tick(), /crash/);
  fake.crash = false;
  restart();
  await tick();
  fake.finish({ ready: true });
  await tick();
  assert.deepEqual(
    fake.sent.map((t) => t.role),
    ["coordinator", "worker", "coordinator", "verifier"],
  );
});

test("an amendment preserves a saved but unsent worker update across restart", async (t) => {
  const { tick, fake, restart } = setup(t);
  await tick();
  fake.finish({ jobs: [task] });
  await tick();
  fake.finish({ summary: "built once", evidence: [proof] });
  const send = fake.send;
  fake.send = async () => {
    throw Error("offline before delivery");
  };
  await assert.rejects(tick(), /offline before delivery/);
  restart();
  fake.send = send;
  await tick({ type: "amend", text: "Also verify the newline" });
  const update = readPrompt(fake.sent.at(-1)!.message!)!;
  assert.match(update.body, /built once/);
  assert.match(update.body, /verify the newline/);
  assert.ok(update.details.some((d) => d.text.includes(proof.check)));
});

test("an amendment supersedes an in-flight plan before it can launch obsolete jobs", async (t) => {
  const { fake, tick } = setup(t);
  await tick();
  await tick({ type: "amend", text: "Do not implement, investigate only" });
  fake.finish({ jobs: [task] });
  await tick();
  assert.equal(fake.sent[1].role, "coordinator");
  assert.match(fake.sent[1].instruction, /investigate only/);
});

test("pause requested while observing prevents a new launch", async (t) => {
  const { fake, tick, goal } = setup(t);
  const start = Promise.withResolvers<void>();
  const done = Promise.withResolvers<void>();
  fake.observe = async () => {
    start.resolve();
    await done.promise;
    return fake.view;
  };
  const live = tick();
  await start.promise;
  const pause = tick({ type: "pause" });
  done.resolve();
  await Promise.all([pause, live]);
  assert.equal(goal().status, "PAUSED");
  assert.equal(fake.sent.length, 0);
});

test("a legacy goal can pass 40 turns across restarts and still reach review", async (t) => {
  const { fake, tick, goal, restart } = setup(t);
  Object.assign(goal(), { budget: 0 });
  Object.assign(goal().config, { maxTurns: 40 });
  await tick();
  for (let i = 0; i < 5; i++) {
    fake.finish({
      jobs: Array.from({ length: 8 }, (_, n) => ({
        ...task,
        task: `task-${i}-${n}`,
      })),
    });
    await tick();
    restart();
    for (const worker of fake.sent.slice(-8))
      fake.finish({ summary: "done", evidence: [proof] }, worker);
    await tick();
  }
  fake.finish({ ready: true });
  await tick();
  fake.finish(pass);
  await tick();
  restart();
  const report = usageReport(goal());
  assert.equal(report.status, "DONE");
  assert.deepEqual(report.scheduled, {
    total: 47,
    coordinator: 6,
    worker: 40,
    verifier: 1,
  });
  assert.equal(report.agents, 42);
  assert.equal(report.turns.at(-1)?.verdict, "PASS");
});

test("receipt recovery, repeated observations and pause preserve usage without duplicates", async (t) => {
  const { fake, tick, goal, advance, restart } = setup(t);
  fake.crash = true;
  await assert.rejects(tick(), /crash/);
  restart();
  fake.crash = false;
  advance(100);
  await tick();
  await tick();
  advance(200);
  fake.finish({ jobs: [task] });
  fake.view.agents[fake.sent[0].id].receipt = {
    startedAt: "2026-01-01T00:00:00Z",
    lastActivityAt: "2026-01-01T00:00:01Z",
    toolCalls: 3,
    lastUsage: { inputTokens: 81, cachedInputTokens: 12, totalCostUsd: 0.02 },
  };
  await tick();
  await tick({ type: "pause" });
  restart();
  await tick({ type: "resume" });
  await tick({ type: "cancel" });
  restart();
  const { history, turns } = usageReport(goal());
  assert.equal(turns.filter((t) => t.id === fake.sent[0].id).length, 1);
  assert.equal(turns[0].queuedAt, 0);
  assert.equal(turns[0].sentAt, 100);
  assert.equal(turns[0].closedAt, 300);
  assert.equal(turns[0].receipt?.lastUsage?.inputTokens, 81);
  assert.equal(turns[1].phase, "void");
  assert.equal(turns[1].receipt, undefined);
  assert.deepEqual(
    history.filter((h) => h.event !== "observe").map((h) => h.event),
    ["pause", "resume", "cancel"],
  );
});

test("a restart after worktree creation keeps all roles on the new checkout and host", async (t) => {
  const { fake, tick, goal, restart } = setup(t, "worktree");
  const checkout = "C:\\worktrees\\goal";
  const workspace = { id: "goal-workspace", cwd: checkout };
  fake.createWorkspace = async () => workspace;
  const observe = fake.observe;
  fake.observe = async () => {
    throw Error("crash before planning");
  };
  await assert.rejects(tick(), /crash before planning/);
  restart();
  fake.createWorkspace = async () => {
    throw Error("duplicate worktree");
  };
  fake.observe = observe;
  await tick();
  fake.finish({ jobs: [task] });
  await tick();
  fake.finish({ summary: "done", evidence: [proof] });
  await tick();
  fake.finish({ ready: true });
  await tick();
  assert.deepEqual(
    new Set(fake.sent.map((t) => t.role)),
    new Set(["coordinator", "worker", "verifier"]),
  );
  for (const turn of fake.sent) {
    assert.equal(turn.host, "srv_windows");
    assert.deepEqual(agentTarget(goal(), turn.role), {
      host: "srv_windows",
      cwd: checkout,
      workspaceId: workspace.id,
    });
  }
});

test("an old goal pinned to a workspace keeps its coordinator in the local home", async (t) => {
  const { fake, tick, goal } = setup(t);
  const saved = goal();
  delete saved.workspaceSource;
  saved.target.workspaceId = "existing";
  fake.createWorkspace = async () => {
    throw Error("unexpected migration");
  };
  await tick();
  assert.equal(fake.sent[0].host, "local");
  assert.deepEqual(agentTarget(goal(), "coordinator"), {
    host: "local",
    cwd: saved.config.home,
  });
  fake.finish({ jobs: [task] });
  await tick();
  assert.equal(fake.sent[1].host, "srv_windows");
  assert.equal(agentTarget(goal(), "worker").workspaceId, "existing");
});
