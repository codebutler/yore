// What a share's folder holds, asked so that "it is not there" and "I could
// not look" are never the same answer: only the first can be a deletion.

import { list, readBlob, stat } from "../../files.ts";
import { throughLink } from "../../files/links.ts";
import { sha256Blob } from "./hash.ts";
import type { DiskState } from "./merge.ts";
import { joinRoot } from "./paths.ts";
import { MAX_FILE_BYTES } from "./protocol.ts";

/** Why a file is not in step. */
export type ProblemReason =
  /** It cannot be read. */
  | "unreadable"
  /** It is a link, or behind one: what that leads to is not in the share. */
  | "link"
  /** It is larger than sync takes. */
  | "large"
  /** It was deleted elsewhere, and the Trash did not take it. */
  | "trash"
  /** It came, and could not be written. */
  | "write"
  /** Here a file has that name, spelled otherwise, that is not in the share. */
  | "spelling";

export type Look = DiskState | { at: "unknown"; why: ProblemReason; error?: unknown };

/** Whether a problem keeps what is there from being seen at all. */
export const unseen = (why: ProblemReason): boolean => why === "unreadable" || why === "link";

/** What is at `rel` now. A file is read whole for its hash. */
export async function lookAt(localRoot: string, rel: string): Promise<Look> {
  const path = joinRoot(localRoot, rel);
  try {
    // With the folder itself gone no way leads into it: that is no link.
    if ((await stat(localRoot)) && (await throughLink(path, localRoot)))
      return { at: "unknown", why: "link" };
    const entry = await stat(path);
    if (!entry) return { at: "gone" };
    const mtime = Number(entry.modifiedAt) || Date.now();
    if (entry.type === "folder") return { at: "there", type: "folder", hash: "", size: 0, mtime };
    if (typeof entry.size === "number" && entry.size > MAX_FILE_BYTES)
      return { at: "unknown", why: "large" };
    const blob = await readBlob(path);
    if (blob.size > MAX_FILE_BYTES) return { at: "unknown", why: "large" };
    return { at: "there", type: "file", hash: await sha256Blob(blob), size: blob.size, mtime };
  } catch (error) {
    return { at: "unknown", why: "unreadable", error };
  }
}

/** What is at `rel`, or the last folder on the way that is there, by the name
 *  it has here; null when that is spelled as in `rel`. A disk may take
 *  "Private" and "private" for one. `known` paths are not looked up. */
export async function spelledHere(
  localRoot: string,
  rel: string,
  known: (rel: string) => boolean,
): Promise<string | null> {
  const asked: string[] = [];
  const here: string[] = [];
  let dir = localRoot.replace(/\/+$/, "");
  for (const name of rel.split("/")) {
    asked.push(name);
    let own = name;
    if (!known(asked.join("/"))) {
      const entry = await stat(`${dir}/${name}`);
      if (!entry) break;
      const listed = await list(dir, { hidden: true });
      const plain = name.normalize("NFC");
      const exact = listed.some((each) => String(each.name).normalize("NFC") === plain);
      if (!exact && entry.id !== undefined)
        own = String(listed.find((each) => each.id === entry.id)?.name ?? name);
    }
    here.push(own);
    dir += `/${own}`;
  }
  return here.every((name, at) => name === asked[at]) ? null : here.join("/");
}

/** Looks for paths in what their folders list, each folder listed once. A
 *  folder that cannot be listed says nothing of what is in it, and a link that
 *  leads nowhere just now is not listed, and is there. */
export function listedPaths(
  localRoot: string,
): (rel: string) => Promise<DiskState["at"] | "link" | null> {
  const listed = new Map<string, Promise<Set<string> | null>>();
  const namesIn = (dir: string) => {
    const known = listed.get(dir);
    if (known) return known;
    const names = list(dir, { hidden: true }).then(
      (entries) => new Set(entries.map((entry) => String(entry.name).normalize("NFC"))),
      () => null,
    );
    listed.set(dir, names);
    return names;
  };
  return async (rel) => {
    let dir = localRoot.replace(/\/+$/, "");
    for (const name of rel.split("/")) {
      const names = await namesIn(dir);
      if (!names) return null;
      if (!names.has(name.normalize("NFC")))
        return (await throughLink(joinRoot(localRoot, rel), localRoot)) ? "link" : "gone";
      dir += `/${name}`;
    }
    return "there";
  };
}

/** Why a share stopped before it told or took anything. */
export type StopReason =
  /** Its folder is not there: moved, deleted, or on a drive that is gone. */
  | "gone"
  /** Its folder cannot be looked into. */
  | "unreadable"
  /** Files are not there, and the folder may not be the one that was synced:
   *  another drive, or the place where one should be. */
  | "other"
  /** Nothing that was synced is in the folder any more. */
  | "empty"
  /** Many files are gone at once. */
  | "many";

/** The folder of a share: its id, which tells it from another folder in its
 *  place, or why there is nothing to look at. */
export async function lookAtRoot(
  localRoot: string,
): Promise<{ id: string | undefined } | { stopped: "gone" | "unreadable" }> {
  try {
    const entry = await stat(localRoot);
    if (entry?.type !== "folder") return { stopped: "gone" };
    await list(localRoot);
    return { id: entry.id };
  } catch {
    return { stopped: "unreadable" };
  }
}
