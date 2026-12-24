// Puts a file where it belongs without ever taking a place from another: a new
// file is written under a name of its own and then given its real one in one
// step that fails when something has it.
import { randomBytes } from "node:crypto";
import { utimes } from "node:fs/promises";
import type { RealFileOperations } from "../../../../sdk/platform/real-files.ts";

type Files = Pick<RealFileOperations, "stat" | "read" | "write" | "move" | "mkdir" | "remove">;

export interface Put {
  /** Where the file is now. */
  readonly path: string;
  /** `same`: a file with that name and content was there. */
  readonly how: "new" | "same" | "beside";
}

const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";

/** `path` with a number before its ending: "notes 2.txt". */
export function numbered(path: string, nth: number): string {
  if (nth === 1) return path;
  const slash = path.lastIndexOf("/") + 1;
  const dot = path.lastIndexOf(".");
  const at = dot > slash ? dot : path.length;
  return `${path.slice(0, at)} ${String(nth)}${path.slice(at)}`;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && Buffer.compare(a, b) === 0;
}

const codeOf = (error: unknown) => (error as { code?: unknown } | null)?.code;

/** Makes the folder of `path`; where a file has the name of one, a folder with
 *  a number after its name is used. The path to use for the file. */
async function roomFor(files: Files, path: string): Promise<string> {
  let folder = "";
  for (const name of folderOf(path).split("/").filter(Boolean)) {
    for (let nth = 1; ; nth++) {
      const at = `${folder}/${name}${nth === 1 ? "" : ` ${String(nth)}`}`;
      const there = await files.stat(at);
      if (there && there.kind !== "directory") continue;
      if (!there)
        await files.mkdir(at, false).catch((error: unknown) => {
          if (codeOf(error) !== "EEXIST") throw error;
        });
      folder = at;
      break;
    }
  }
  return `${folder}/${path.slice(path.lastIndexOf("/") + 1)}`;
}

/** Writes `bytes` as the file at `path`, or beside the one that is there. */
export async function putFile(
  files: Files,
  wanted: string,
  bytes: Uint8Array,
  modifiedAt: number,
): Promise<Put> {
  const path = await roomFor(files, wanted);
  // Something that has it already is the usual case the second time.
  const early = await sameAt(files, path, bytes);
  if (early) return early;
  const making = `${folderOf(path)}/.yore-bringing-${randomBytes(6).toString("hex")}`;
  try {
    await files.write(making, bytes);
    if (Number.isFinite(modifiedAt) && modifiedAt > 0)
      await utimes(making, new Date(), new Date(modifiedAt)).catch(() => {});
    for (let nth = 1; ; nth++) {
      const at = numbered(path, nth);
      try {
        await files.move(making, at);
        return { path: at, how: nth === 1 ? "new" : "beside" };
      } catch (error) {
        if (codeOf(error) !== "EEXIST" || nth > 9999) throw error;
      }
    }
  } catch (error) {
    await files.remove(making).catch(() => {});
    throw error;
  }
}

/** The file with this content that is at `path`, or at the same name with a
 *  number: an archive brought twice brings nothing the second time. */
async function sameAt(files: Files, path: string, bytes: Uint8Array): Promise<Put | null> {
  for (let nth = 1; ; nth++) {
    const at = numbered(path, nth);
    const there = await files.stat(at);
    if (!there) return null;
    if (there.kind !== "file" || there.link?.broken || there.size !== bytes.length) continue;
    if (sameBytes(await files.read(at), bytes)) return { path: at, how: "same" };
  }
}

/** Gives the item at `from` the name `to`, or that name with a number. */
export async function moveBeside(files: Files, from: string, to: string): Promise<string> {
  const path = await roomFor(files, to);
  for (let nth = 1; ; nth++) {
    const at = numbered(path, nth);
    try {
      await files.move(from, at, { acrossVolumes: true });
      return at;
    } catch (error) {
      if (codeOf(error) !== "EEXIST" || nth > 9999) throw error;
    }
  }
}
