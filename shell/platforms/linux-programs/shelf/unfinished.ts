// Folders that are being made. Each is made under a hidden name and gets its own
// once it is whole, so what a crash leaves is never taken for a game or a
// program, and takes no name from one.
//
// The home folder may be on a file server and used from several computers. The
// name says which computer makes it, and in which process: nobody else can say
// whether that goes on.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { lstat, mkdir, readdir, rm, stat } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { isRunning } from "../../../../sdk/platform/native/linux/scopes.ts";

const UUID = "[\\da-f]{8}(?:-[\\da-f]{4}){3}-[\\da-f]{12}";
const UNFINISHED = new RegExp(`^\\.yore-new-([\\da-f]{12})-(\\d+)-${UUID}$`);
/** A container can have the computer's name and id and see none of its processes. */
const OLD_MS = 24 * 60 * 60_000;

/** This computer, told apart from others. Its id is nobody else's to read. */
function thisComputer(): string {
  let machine = "";
  try {
    machine = readFileSync("/etc/machine-id", "utf8");
  } catch {
    // A container has none.
  }
  const of = `yore-new ${hostname()} ${machine}`;
  return createHash("sha256").update(of).digest("hex").slice(0, 12);
}

export const unfinishedName = (pid = process.pid): string =>
  `.yore-new-${thisComputer()}-${String(pid)}-${crypto.randomUUID()}`;

/** Removes what nobody finishes in `top`: a process of this computer made it
 *  that is gone, and that a day ago. */
async function removeUnfinished(top: string): Promise<void> {
  const here = thisComputer();
  for (const name of await readdir(top)) {
    const [, computer, maker] = UNFINISHED.exec(name) ?? [];
    if (computer !== here || isRunning(Number(maker))) continue;
    const path = join(top, name);
    try {
      // (What is made is in a folder in it, so this is about when that began.)
      if (Date.now() - (await stat(path)).mtimeMs < OLD_MS) continue;
      await rm(path, { recursive: true, force: true });
    } catch (error) {
      console.warn("[programs] an unfinished folder stays:", error);
    }
  }
}

/** Has `make` fill a new hidden folder in `top` and give what is there by its
 *  own name in the end. The hidden one is gone then, also when that fails. */
export async function madeWhole<T>(top: string, make: (hidden: string) => Promise<T>): Promise<T> {
  await mkdir(top, { recursive: true });
  // They may take the room that this one needs.
  await removeUnfinished(top);
  const hidden = join(top, unfinishedName());
  await mkdir(hidden, { mode: 0o700 });
  try {
    return await make(hidden);
  } finally {
    await rm(hidden, { recursive: true, force: true });
  }
}

const codeOf = (error: unknown) => String((error as { code?: unknown } | null)?.code);

export const isThere = (path: string) =>
  lstat(path).then(
    () => true,
    (error: unknown) => {
      if (codeOf(error) === "ENOENT") return false;
      throw error;
    },
  );

/** Whether a folder was not given a name because somebody else's has it. */
export const isTaken = (error: unknown) =>
  ["EEXIST", "ENOTEMPTY", "ENOTDIR"].includes(codeOf(error));
