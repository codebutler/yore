// What a share's folder holds, asked so that "it is not there" and "I could
// not look" are never the same answer: only the first can be a deletion.

import { list, readBlob, stat } from "../../files.ts";
import { checkMayGive, lastingId, spaceAt } from "../../files/internal/files-binding.ts";
import type { Sight } from "../../files/internal/sight.ts";
import { throughLink } from "../../files/links.ts";
import { sha256Blob } from "./hash.ts";
import type { DiskState } from "./merge.ts";
import { sightOf } from "./own-files.ts";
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
  /** It waits for room on the disk. */
  | "full"
  /** Here a file has that name, spelled otherwise, that is not in the share. */
  | "spelling";

export type Look = Seen | { at: "unknown"; why: ProblemReason; error?: unknown };

/** What is there, or that nothing is; it is changed only while that is so. */
export type Seen = DiskState & { readonly sight: Sight };

/** Whether a problem keeps what is there from being seen at all. */
export const unseen = (why: ProblemReason): boolean => why === "unreadable" || why === "link";

/** What is at `rel` now. A file is read whole for its hash. */
export async function lookAt(localRoot: string, rel: string): Promise<Look> {
  const path = joinRoot(localRoot, rel);
  try {
    let hash = "";
    // First: what is read afterwards is this, or it is changed since.
    const sight = await sightOf(path, async (blob) => (await sha256Blob(blob)) === hash);
    const { item } = sight;
    // With the folder itself gone no way leads into it: that is no link.
    if (
      (await stat(localRoot))?.type === "folder" &&
      (item?.isLink || (await throughLink(path, localRoot)))
    )
      return { at: "unknown", why: "link" };
    if (!item) return { at: "gone", sight };
    const mtime = item.modifiedAt || Date.now();
    if (item.type === "folder")
      return { at: "there", type: "folder", hash: "", size: 0, mtime, sight };
    if (item.size !== undefined && item.size > MAX_FILE_BYTES)
      return { at: "unknown", why: "large" };
    const blob = await readBlob(path);
    if (blob.size > MAX_FILE_BYTES) return { at: "unknown", why: "large" };
    hash = await sha256Blob(blob);
    return {
      at: "there",
      type: "file",
      hash,
      size: blob.size,
      mtime,
      sight,
    };
  } catch (error) {
    return { at: "unknown", why: "unreadable", error };
  }
}

/** What a folder lists: the names, and the name of each by its id. */
interface Listing {
  readonly names: ReadonlySet<string>;
  readonly byId: ReadonlyMap<unknown, string>;
  /** Those of the names that are links. */
  readonly links: ReadonlySet<string>;
}

/** What is left free for everything else on a disk, at most this part of it. */
const KEPT_FREE = 1024 ** 3;
const KEPT_FREE_PART = 0.05;

/** Whether `bytes` more would fill up a disk that one of `folders` is on. */
export async function wouldFill(folders: readonly string[], bytes: number): Promise<boolean> {
  for (const folder of folders) {
    const space = await spaceAt(folder);
    if (space && space.free - bytes < Math.min(KEPT_FREE, space.total * KEPT_FREE_PART))
      return true;
  }
  return false;
}

/** Lists folders, each once: for looking at many paths in one go. */
export function listOnce(): (dir: string) => Promise<Listing> {
  const listed = new Map<string, Promise<Listing>>();
  return (dir) => {
    const known = listed.get(dir);
    if (known) return known;
    const listing = list(dir, { hidden: true }).then((entries) => ({
      names: new Set(entries.map((entry) => String(entry.name).normalize("NFC"))),
      byId: new Map(entries.map((entry) => [entry.id, String(entry.name)])),
      links: new Set(
        entries.flatMap((entry) => (entry.linkTarget ? [String(entry.name).normalize("NFC")] : [])),
      ),
    }));
    listed.set(dir, listing);
    return listing;
  };
}

/** What is at `rel`, or the last folder on the way that is there, by the name
 *  it has here; null when that is spelled as in `rel`. A disk may take
 *  "Private" and "private" for one. `known` paths are not looked up. */
export async function spelledHere(
  localRoot: string,
  rel: string,
  known: (rel: string) => boolean,
  listing = listOnce(),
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
      const { names, byId } = await listing(dir);
      if (!names.has(name.normalize("NFC")) && entry.id !== undefined)
        own = byId.get(entry.id) ?? name;
    }
    here.push(own);
    dir += `/${own}`;
  }
  return here.every((name, at) => name === asked[at]) ? null : here.join("/");
}

/** Looks for paths in what their folders list, each folder listed once. A
 *  folder that cannot be listed says nothing of what is in it, and neither does
 *  a link of what is behind it. */
export function listedPaths(
  localRoot: string,
): (rel: string) => Promise<DiskState["at"] | "link" | null> {
  const listing = listOnce();
  return async (rel) => {
    let dir = localRoot.replace(/\/+$/, "");
    for (const name of rel.split("/")) {
      const listed = await listing(dir).catch(() => null);
      if (!listed) return null;
      const known = name.normalize("NFC");
      if (listed.links.has(known)) return "link";
      if (!listed.names.has(known)) return "gone";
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

/** What listing a link that leads to no folder says. */
const LEADS_NOWHERE = new Set<unknown>(["ENOENT", "ENOTDIR", "ELOOP"]);

/** The folder of a share: its id, which tells it from another folder in its
 *  place, or why there is nothing to look at. */
export async function lookAtRoot(
  localRoot: string,
): Promise<{ id: string | undefined } | { stopped: "gone" | "unreadable" }> {
  try {
    const entry = await stat(localRoot);
    if (entry?.type !== "folder") {
      // A link may lead to a folder that cannot be looked into.
      if (entry?.linkTarget)
        await list(localRoot).catch((error: unknown) => {
          const code = error instanceof Error && "code" in error ? error.code : undefined;
          if (!LEADS_NOWHERE.has(code)) throw error;
        });
      return { stopped: "gone" };
    }
    // A share kept from before, or a link that leads elsewhere by now.
    await checkMayGive(localRoot);
    await list(localRoot);
    return { id: (await lastingId(localRoot)) ?? undefined };
  } catch {
    return { stopped: "unreadable" };
  }
}
