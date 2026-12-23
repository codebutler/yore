// Where a shelf's games are on the disk.
import { execFile } from "node:child_process";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";

/** A folder for `name` in `parent` that is not there yet, made. */
export async function freshFolder(parent: string, name: string): Promise<string> {
  await mkdir(parent, { recursive: true });
  const base = name.replaceAll("/", "-").replace(/^\.+/, "").trim() || "Game";
  for (let n = 1; ; n++) {
    const path = join(parent, n === 1 ? base : `${base} ${String(n)}`);
    try {
      await mkdir(path);
      return path;
    } catch (error) {
      if ((error as { code?: unknown }).code !== "EEXIST") throw error;
    }
  }
}

/** Unpacks the archive `file` to a folder of its own in `parent`. */
export async function unpack(file: string, parent: string): Promise<string> {
  const name = basename(file).replace(/\.[^.]*$/, "");
  const folder = await freshFolder(parent, name);
  try {
    // libarchive's, which pacman stands on: it writes nothing outside.
    await promisify(execFile)("bsdtar", ["-x", "-f", file, "-C", folder], { maxBuffer: 1 << 24 });
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    const said = (error as { stderr?: unknown }).stderr;
    throw new Error(
      `${basename(file)} could not be unpacked${typeof said === "string" && said.trim() ? `: ${said.trim().split("\n")[0] ?? ""}` : "."}`,
      { cause: error },
    );
  }
  await singleFolder(folder);
  return folder;
}

/** Makes a folder that holds a single folder be that folder. */
export async function singleFolder(folder: string): Promise<void> {
  const [only, ...rest] = await readdir(folder, { withFileTypes: true });
  if (!only?.isDirectory() || rest.length) return;
  const inner = join(folder, only.name);
  const aside = `${folder}.unpacked`;
  await rename(inner, aside);
  await rm(folder, { recursive: true });
  await rename(aside, folder);
}

/** Whether `folder` is there. */
export const isFolder = (path: string) =>
  stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  );
