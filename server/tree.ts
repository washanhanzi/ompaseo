import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readlink, readdir } from "node:fs/promises";
import { join } from "node:path";

export type Node = { id: string; labels: Record<string, string> };
export function descendants(roots: Set<string>, rows: Node[]) {
  const ids = new Set(roots);
  for (let size = -1; size !== ids.size;) {
    size = ids.size;
    for (const row of rows)
      if (ids.has(row.labels["paseo.parent-agent-id"])) ids.add(row.id);
  }
  return ids;
}

// Read file contents, not mtimes or agent commentary. Only run during settlement/review.
export async function treeDigest(cwd: string) {
  const hash = createHash("sha256");
  async function visit(dir: string) {
    for (const name of (await readdir(join(cwd, dir))).sort()) {
      if (
        [".git", "node_modules", ".venv", "target", "__pycache__"].includes(
          name,
        )
      )
        continue;
      const rel = join(dir, name),
        path = join(cwd, rel);
      const stat = await lstat(path);
      hash.update(
        JSON.stringify([
          rel,
          stat.mode,
          stat.size && stat.isFile() ? stat.size : 0,
        ]),
      );
      if (stat.isDirectory()) await visit(rel);
      else if (stat.isSymbolicLink()) hash.update(await readlink(path));
      else if (stat.isFile())
        for await (const bytes of createReadStream(path)) hash.update(bytes);
    }
  }
  await visit(".");
  return hash.digest("hex");
}
