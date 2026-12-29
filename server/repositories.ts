import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Goal } from "./model.ts";
import { treeDigest } from "./tree.ts";

const run = promisify(execFile);
async function git(cwd: string, ...args: string[]) {
  const { stdout } = await run(
    "git",
    ["--no-optional-locks", "-c", "core.fsmonitor=false", "-C", cwd, ...args],
    { timeout: 30000, maxBuffer: 32 * 1024 * 1024 },
  );
  return stdout;
}
export type Repository = {
  cwd: string;
  head?: string;
  dirty: string[];
};

async function inspect(cwd: string): Promise<Repository> {
  if (
    (await realpath(cwd)) !== cwd ||
    (await git(cwd, "rev-parse", "--show-toplevel")).trimEnd() !== cwd
  )
    throw Error("Expected a Git checkout root: " + cwd);
  const dirty = (
    await git(
      cwd,
      "status",
      "--porcelain=v1",
      "-z",
      "--no-renames",
      "--untracked-files=all",
    )
  )
    .split("\0")
    .filter(Boolean);
  const head =
    (
      await git(cwd, "rev-parse", "--verify", "--quiet", "HEAD").catch((e) => {
        if (e.code !== 1) throw e;
        return "";
      })
    ).trim() || undefined;
  return { cwd, head, dirty };
}

export async function baseline(primary: string, additional: string[] = []) {
  const repos: Repository[] = [];
  for (const cwd of new Set([primary, ...additional])) {
    if (
      cwd === primary &&
      !(await lstat(join(cwd, ".git")).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "ENOENT") throw e;
      }))
    )
      continue;
    repos.push(await inspect(cwd));
  }
  return repos;
}

export async function checkoutDigest(g: Goal) {
  const hash = createHash("sha256");
  const roots = new Set([
    g.target.cwd,
    ...(g.repositories ?? []).map((r) => r.cwd),
  ]);
  for (const cwd of roots) {
    if (g.repositories?.some((r) => r.cwd === cwd)) {
      hash.update(JSON.stringify(await inspect(cwd)));
      hash.update(await git(cwd, "ls-files", "--stage", "-z"));
    }
    hash.update(await treeDigest(cwd));
  }
  return hash.digest("hex");
}

// Claims come from reports. Never attribute all activity during a turn to the agent.
export async function cancellationReport(g: Goal) {
  const lines: string[] = [];
  const claims = g.turns.flatMap((t) =>
    (t.changes ?? []).map((c) => ({
      ...c,
      owner:
        (g.attempts.find((a) => a.id === t.attemptId)?.taskId ?? t.role) +
        " / " +
        t.id.slice(0, 8),
    })),
  );
  for (const a of g.attempts)
    if (a.status === "cancelled")
      lines.push("Interrupted " + a.taskId + " · " + a.scope);
  for (const repo of g.repositories ?? []) {
    const add = (line: string) => lines.push(repo.cwd + " · " + line);
    add("Baseline " + (repo.head ?? "unborn HEAD"));
    for (const item of repo.dirty) add("Pre-existing · " + item);
    try {
      const now = await inspect(repo.cwd);
      const reports = claims.filter(
        (c) =>
          c.repository === repo.cwd ||
          (c.repository === "." && repo.cwd === g.target.cwd),
      );
      const commits = now.head
        ? (
            await git(
              repo.cwd,
              "rev-list",
              repo.head ? repo.head + ".." + now.head : now.head,
            )
          )
            .trim()
            .split("\n")
            .filter(Boolean)
        : [];
      for (const id of commits) {
        const owners = reports
          .filter((c) => c.commits.includes(id))
          .map((c) => c.owner);
        add(
          (owners.length
            ? "Reported by " + owners.join(", ")
            : "Unattributed commit") +
            " · " +
            id,
        );
      }
      for (const item of now.dirty) {
        const file = item.slice(3);
        const owners = reports
          .filter((c) => c.files.includes(file))
          .map((c) => c.owner);
        const prior = repo.dirty.some((old) => old.slice(3) === file);
        add(
          "Working tree · " +
            item +
            (prior ? " · already dirty at baseline" : "") +
            (owners.length
              ? " · reported by " + owners.join(", ")
              : " · unattributed"),
        );
      }
    } catch (error) {
      add("Inspection incomplete · " + String(error));
    }
  }
  return lines;
}
