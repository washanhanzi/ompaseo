import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { join, isAbsolute, sep, win32 } from "node:path";
import { homedir } from "node:os";
import { z } from "zod";
import { atomic } from "./engine.ts";
import { settings, type Goal, type Target, type Settings } from "./model.ts";

export const daemonHome = process.env.PASEO_HOME ?? join(homedir(), ".paseo");
export const root = join(daemonHome, "ompaseo");

export function homes() {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const file = join(root, "homes.json");
  if (!existsSync(file))
    atomic(
      file,
      JSON.stringify(
        [settings.parse({ name: "Personal", home: join(root, "personal") })],
        null,
        2,
      ),
    );
  const entries = z
    .array(settings)
    .min(1)
    .parse(JSON.parse(readFileSync(file, "utf8")));
  for (const config of entries) {
    if (!isAbsolute(config.home)) throw Error("Expected absolute home path");
    for (const key of ["worker", "coordinator", "verifier"] as const)
      if (!/^codex\/[^/]+$/.test(config[key]))
        throw Error("Only Codex sandbox settings are supported");
    mkdirSync(join(config.home, "skills"), { recursive: true, mode: 0o700 });
    mkdirSync(join(config.home, "references"), {
      recursive: true,
      mode: 0o700,
    });
    const charter = join(config.home, "AGENTS.md");
    if (!existsSync(charter))
      atomic(
        charter,
        "# " +
          config.name +
          "\n\nRead relevant skills and references. Keep implementation in the target workspace.\n",
      );
    config.home = realpathSync(config.home);
  }
  if (new Set(entries.map((e) => e.name)).size !== entries.length)
    throw Error("Orchestrator names must be unique");
  return entries;
}

export function targetFor(target: Target, configs: Settings[]): Target {
  if (target.host !== "local") {
    if (!isAbsolute(target.cwd) && !win32.isAbsolute(target.cwd))
      throw Error("Use an absolute path on the connected host");
    return target;
  }
  if (!isAbsolute(target.cwd) || !statSync(target.cwd).isDirectory())
    throw Error("Choose an existing absolute target directory");
  const cwd = realpathSync(target.cwd);
  for (const home of [root, ...configs.map((c) => c.home)]) {
    if (
      cwd === home ||
      cwd === sep ||
      cwd.startsWith(home + sep) ||
      home.startsWith(cwd + sep)
    )
      throw Error(
        "Target must be separate from orchestrator homes and storage",
      );
  }
  return { ...target, cwd };
}

export function project(g: Goal) {
  const dir = join(g.config.home, "goals", g.id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const [name, data] of Object.entries({
    brief: {
      request: g.request,
      target: g.target,
      amendments: g.amendments,
      decisions: g.decisions,
    },
    criteria: { revision: g.criteriaRevision, criteria: g.criteria },
    evidence: {
      revision: g.evidenceRevision,
      evidence: g.evidence,
      reviews: g.reviews,
    },
  }))
    atomic(join(dir, name + ".json"), JSON.stringify(data, null, 2));
}
