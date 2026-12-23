// The files of the Mac disk and of the folders programs have. A Mac in its
// sandbox writes there, and an engine that was broken into could leave a link
// anywhere. Reading through one tells the Mac nothing, but what is copied,
// written or thrown away has to be what the path says: no part of it is a link.
// What comes is made whole in a folder no Mac sees, and moved.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  openSandbox,
  type SandboxFolder,
} from "../../../../sdk/platform/native/linux/programs/bubblewrap.ts";
import { within } from "../../linux-share/within.ts";
import { holdFolder, isItself, led } from "../shelf/held.ts";

/** Runs a tool that sees nothing but `folders`. */
export async function runApart(
  folders: readonly SandboxFolder[],
  command: readonly string[],
): Promise<void> {
  const sandbox = openSandbox({ folder: "/", folders, environment: {} }, command);
  let said = "";
  try {
    const [program = "", ...args] = sandbox.command;
    const child = spawn(program, args, { stdio: ["ignore", "pipe", "pipe", ...sandbox.files] });
    for (const stream of [child.stdout, child.stderr])
      stream?.on("data", (bytes: Uint8Array) => {
        said = (said + new TextDecoder().decode(bytes)).slice(-4096);
      });
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    if (code !== 0) throw new Error(said.trim().split("\n").at(-1) || "It did not work.");
  } finally {
    sandbox.close();
  }
}

/** Does `work` in a new folder in `coming`, which goes afterwards. */
export async function inComing<T>(
  coming: string,
  work: (folder: string) => Promise<T>,
): Promise<T> {
  await mkdir(coming, { recursive: true });
  const folder = await mkdtemp(join(coming, "new-"));
  try {
    return await work(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** Makes the folder `path`, and those it is in. */
export async function makeFolder(path: string): Promise<void> {
  const make = () => within("", path, led(path), (by) => mkdir(by));
  try {
    await make();
  } catch (error) {
    const { code } = error as { code?: unknown };
    if (code === "ENOENT" && dirname(path) !== path) {
      await makeFolder(dirname(path));
      await make();
    } else if (code !== "EEXIST" || !(await isItself(path))) throw error;
  }
}

/** Copies a file or a folder, links as the links they are: with the folder it
 *  is in and no more, so that none is followed out of there. */
export async function copyHeld(from: string, to: string, coming: string): Promise<void> {
  const name = basename(from);
  await inComing(coming, async (folder) => {
    await runApart(
      [
        { from: holdFolder(dirname(from)), to: "/in" },
        { from: folder, to: "/out", writable: true },
      ],
      ["cp", "-a", "--", `/in/${name}`, "/out/"],
    );
    await within("", to, led(to), (by) => rename(join(folder, name), by));
  });
}

/** `files`, where these three go through no link. */
export function heldFiles<
  F extends { moveToTrash(path: string): Promise<unknown>; copy: unknown; mkdir: unknown },
>(files: F, coming: string) {
  return {
    ...files,
    mkdir: makeFolder,
    copy: (from: string, to: string) => copyHeld(from, to, coming),
    async moveToTrash(path: string) {
      if (!(await isItself(dirname(path)))) throw led(path)();
      return files.moveToTrash(path);
    },
  };
}
