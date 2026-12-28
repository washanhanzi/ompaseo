import assert from "node:assert/strict";
import { test } from "node:test";
import { settingsRpc } from "@getpaseo/plugin";
import { preferencesFor } from "../client/role-preferences.ts";
import { rolePreferences } from "../shared/inbox.ts";
import { launchConfig } from "../server/agents.ts";
import { newGoal, settings } from "../server/model.ts";
import { agentProviders, teamSettings } from "../shared/agents.ts";

const home = settings.parse({
  name: "Personal",
  home: "/home/goals",
  coordinator: "codex/coder",
  worker: "codex/coder",
  verifier: "codex/coder",
});
const target = { host: "local", cwd: "/project" };
const providers = agentProviders([
  {
    provider: "codex",
    enabled: true,
    status: "ready",
    modes: [{ id: "auto", label: "Default Permissions" }],
    models: [
      {
        provider: "codex",
        id: "coder",
        label: "Coder",
        thinkingOptions: [{ id: "high", label: "High" }],
      },
      {
        provider: "codex",
        id: "retired",
        label: "Retired",
        isSelectable: false,
      },
    ],
  },
  {
    provider: "claude",
    enabled: true,
    status: "ready",
    defaultModeId: "bypassPermissions",
    modes: [
      { id: "bypassPermissions", label: "Bypass", isUnattended: true },
      { id: "default", label: "Default" },
    ],
    models: [{ provider: "claude", id: "opus", label: "Opus" }],
  },
]);

test("a provider's unattended default requires an explicit choice for that role", () => {
  const profile = { ...home, worker: "claude/opus" };
  const defaults = teamSettings(providers, profile);
  assert.equal(defaults.error, undefined);
  assert.equal(defaults.agents.worker.modeId, "default");
  const chosen = teamSettings(providers, profile, {
    worker: { provider: "claude/opus", modeId: "bypassPermissions" },
  });
  assert.equal(chosen.error, undefined);
  assert.equal(chosen.agents.worker.modeId, "bypassPermissions");
});

test("dispatch detects stale models, thinking levels and access modes on the affected role", () => {
  const worker = { provider: "claude/opus", modeId: "default" };
  assert.match(
    teamSettings(providers, home, { verifier: { provider: "codex/retired" } })
      .error ?? "",
    /Verifier model .*unavailable/,
  );
  assert.match(
    teamSettings(providers, home, {
      worker: { ...worker, thinkingOptionId: "high" },
    }).error ?? "",
    /thinking level .*worker/,
  );
  assert.match(
    teamSettings(providers, home, { worker: { ...worker, modeId: "auto" } })
      .error ?? "",
    /access mode .*worker/,
  );
});

test("after recovery each role keeps its selection and native modes do not inherit Codex sandbox overrides", () => {
  const { agents, error } = teamSettings(providers, home, {
    coordinator: { provider: "codex/coder", thinkingOptionId: "high" },
    worker: { provider: "claude/opus", modeId: "default" },
    verifier: { provider: "codex/coder", modeId: "auto" },
  });
  assert.equal(error, undefined);
  const saved = JSON.stringify(
    newGoal("g", "test", home, target, "directory", agents),
  );
  const goal = JSON.parse(saved);
  const coordinator = launchConfig(goal, "coordinator");
  assert.equal(coordinator.options?.sandbox_mode, "read-only");
  assert.equal(coordinator.thinkingOptionId, "high");
  assert.deepEqual(launchConfig(goal, "worker"), {
    provider: "claude/opus",
    modeId: "default",
  });
  assert.deepEqual(launchConfig(goal, "verifier"), {
    provider: "codex/coder",
    modeId: "auto",
  });
});

test("goals saved before role settings retain worker write access and read-only review", () => {
  const goal = newGoal("old", "test", home, target);
  const worker = launchConfig(goal, "worker");
  const verifier = launchConfig(goal, "verifier");
  assert.equal(worker.options?.sandbox_mode, "workspace-write");
  assert.equal(worker.toolPolicy?.unmatched, "ask");
  assert.equal(verifier.options?.sandbox_mode, "read-only");
  assert.equal(verifier.toolPolicy?.unmatched, "deny");
});

test("saved roles survive a settings round trip and reset only for the selected orchestrator and host", () => {
  const local = (values: Parameters<typeof preferencesFor>[0]) =>
    preferencesFor(values, "Personal", "local");
  const worker = { provider: "claude/opus", modeId: "default" };
  const coordinator = { provider: "codex/coder", thinkingOptionId: "high" };
  const remote = preferencesFor({}, "Personal", "remote").update(
    "worker",
    worker,
  );
  const other = preferencesFor(remote, "Team", "local").update(
    "coordinator",
    coordinator,
  );
  assert.equal(local(other).overrides, undefined);
  const one = local(other).update("worker", worker);
  const two = local(one).update("coordinator", coordinator);
  const restored = rolePreferences.schema.parse(
    JSON.parse(JSON.stringify(two)),
  );
  assert.deepEqual(local(restored).overrides, { worker, coordinator });
  assert.deepEqual(local(restored).reset(), other);
});

test("returning to default thinking and access clears saved overrides without invalid JSON", () => {
  const provider = "codex/coder";
  const before = preferencesFor({}, "Personal", "local").update("verifier", {
    provider,
    modeId: "auto",
    thinkingOptionId: "high",
  });
  const after = preferencesFor(before, "Personal", "local").update("verifier", {
    provider,
    modeId: undefined,
    thinkingOptionId: undefined,
  });
  const { values } = settingsRpc(rolePreferences.id).write.input.parse({
    revision: "1",
    values: after,
  });
  assert.deepEqual(
    preferencesFor(rolePreferences.schema.parse(values), "Personal", "local")
      .overrides?.verifier,
    { provider },
  );
});
