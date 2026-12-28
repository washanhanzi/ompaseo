import type { createHostClient } from "@getpaseo/client/node";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, posix, win32 } from "node:path";
import { directoryRestriction, targetFor } from "./home.ts";
import type { Settings } from "./model.ts";

type Files = Pick<
  ReturnType<typeof createHostClient>,
  "listDirectory" | "getDirectorySuggestions"
>;

export async function browse(
  files: Files,
  host: string,
  path: string | undefined,
  configs: Settings[],
) {
  if (!path && host !== "local") {
    // Ask the destination for absolute paths without assuming its home or OS.
    const { directories, error } = await files.getDirectorySuggestions({
      query: "~/",
      includeFiles: false,
      includeDirectories: true,
      limit: 100,
    });
    if (error) throw Error(error);
    return {
      cwd: null,
      parent: null,
      children: directories,
      restriction: null,
    };
  }

  let cwd = path ?? homedir();
  let restriction = null;
  if (host === "local") {
    if (cwd === "~" || cwd.startsWith("~/"))
      cwd = join(homedir(), cwd.slice(1));
    if (!isAbsolute(cwd)) throw Error("Enter an absolute project path.");
    cwd = await realpath(cwd).catch((error) => {
      if (error.code === "ENOENT")
        throw Error("Project directory does not exist.");
      throw error;
    });
    // Ancestors of orchestrator homes are navigable but cannot be selected.
    restriction = directoryRestriction(cwd, configs);
  } else {
    cwd = targetFor({ host, cwd }, configs).cwd;
  }
  const paths = isAbsolute(cwd) ? posix : win32;
  const { entries } = await files.listDirectory(cwd, ".");
  const children = entries
    .filter((e) => e.kind === "directory")
    .map((e) => e.name)
    .sort(
      (a, b) =>
        Number(a.startsWith(".")) - Number(b.startsWith(".")) ||
        a.localeCompare(b),
    )
    .map((name) => paths.join(cwd, name));

  const parent = paths.dirname(cwd);
  return { cwd, parent: parent === cwd ? null : parent, children, restriction };
}

export async function selectedTarget(
  files: Files,
  host: string,
  cwd: string,
  configs: Settings[],
) {
  const target = targetFor({ host, cwd }, configs);
  if (target.cwd !== cwd)
    throw Error("Project directory changed. Choose it again.");
  if (host !== "local") await files.listDirectory(cwd, ".");
  return target;
}
