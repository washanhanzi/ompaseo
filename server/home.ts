import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { join, isAbsolute, posix, sep, win32 } from "node:path";
import { homedir } from "node:os";
import { z } from "zod";
import { documentDirectory, documents } from "./documents.ts";
import { usageReport } from "./usage.ts";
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
          "\n\nRead relevant skills and references. Keep implementation in the project directory.\n",
      );
    config.home = realpathSync(config.home);
  }
  if (new Set(entries.map((e) => e.name)).size !== entries.length)
    throw Error("Orchestrator names must be unique");
  return entries;
}

export function targetFor(target: Target, configs: Settings[]): Target {
  if (target.host !== "local") {
    const paths = isAbsolute(target.cwd) ? posix : win32;
    if (!paths.isAbsolute(target.cwd) || paths.parse(target.cwd).root === "\\")
      throw Error("Use an absolute path on the connected host");
    const path = paths.normalize(target.cwd);
    const cwd =
      path !== paths.parse(path).root && path.endsWith(paths.sep)
        ? path.slice(0, -1)
        : path;
    return { ...target, cwd };
  }
  if (
    !isAbsolute(target.cwd) ||
    !statSync(target.cwd, { throwIfNoEntry: false })?.isDirectory()
  )
    throw Error("Choose an existing project directory using an absolute path");
  const cwd = realpathSync(target.cwd);
  const restriction = directoryRestriction(cwd, configs);
  if (restriction) throw Error(restriction);
  return { ...target, cwd };
}

export function directoryRestriction(cwd: string, configs: Settings[]) {
  for (const home of [root, ...configs.map((c) => c.home)]) {
    if (
      cwd === home ||
      cwd === sep ||
      cwd.startsWith(home + sep) ||
      home.startsWith(cwd + sep)
    )
      return "Choose a project directory separate from orchestrator homes and storage.";
  }
  return null;
}

// Only trust files this process has written. A restart or an evicted entry
// rebuilds from authoritative state, without ever reading a mirror as input.
const mirrors = new Map<string, { hash: string; stamp: string }>();

function stamp(file: string) {
  const s = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (s?.isFile() && s.nlink === 1n && (s.mode & 0o777n) === 0o600n)
    return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join("/");
}

function mirror(file: string, content: string) {
  const hash = createHash("sha256").update(content).digest("hex");
  const previous = mirrors.get(file);
  if (previous?.hash === hash && previous.stamp === stamp(file)) return;

  atomic(file, content);
  const written = stamp(file);
  mirrors.delete(file);
  if (!written) return;
  if (mirrors.size >= 256) mirrors.delete(mirrors.keys().next().value!);
  mirrors.set(file, { hash, stamp: written });
}

export function project(g: Goal) {
  const goals = join(g.config.home, "goals");
  const dir = join(goals, g.id);
  for (const folder of [goals, dir]) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (!lstatSync(folder).isDirectory())
      throw Error("Expected a private goal directory.");
  }
  for (const [name, data] of Object.entries({
    usage: usageReport(g),
    brief: {
      request: g.request,
      target: g.target,
      amendments: g.amendments,
      decisions: g.decisions,
      repositories: g.repositories,
      changes: g.turns
        .filter((t) => t.changes?.length)
        .map((t) => ({
          turnId: t.id,
          attemptId: t.attemptId,
          changes: t.changes,
        })),
      cancellation: g.cancellation,
    },
    criteria: {
      revision: g.criteriaRevision,
      criteria: g.criteria,
      index: g.criterionIndex,
      phases: g.phases,
      phaseIndex: g.phaseIndex,
    },
    evidence: {
      revision: g.evidenceRevision,
      evidence: g.evidence,
      reviews: g.reviews,
      findings: g.findings,
    },
  }))
    mirror(join(dir, name + ".json"), JSON.stringify(data, null, 2));
  for (const [revision, pages] of Object.entries({
    ...g.archivedDocuments,
    [g.revision]: documents(g),
  })) {
    const folder = documentDirectory(g, Number(revision));
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (!lstatSync(folder).isDirectory())
      throw Error("Expected a private goal directory.");
    for (const [file, markdown] of Object.entries(pages))
      mirror(join(folder, file), markdown);
  }
}
