import { propertyAt } from "../../../std/record.ts";
// Walk a local sync root into SyncEntry records.

import { isExchanged } from "../../../platform/real-files.ts";
import { list, readBlob, stat } from "../../files.ts";
import { folderPolicyForPath } from "../../files/policy.ts";
import { sha256Blob } from "./hash.ts";
import { MAX_FILE_BYTES, type SyncEntry } from "./protocol.ts";
import { libraryRoot } from "./folders.ts";
import { basename, isOwnName, relFromRoot, sanitizeRelPath } from "./paths.ts";
import { EMPTY_SYNC_IGNORE, type SyncIgnoreMatcher } from "./ignore.ts";

export interface LocalTreeScan {
  entries: Map<string, SyncEntry>;
  /** Paths (including directory prefixes) that were present but could not be scanned. */
  unavailable: Set<string>;
  /** Symbolic links. What one leads to is not in the share, and may hold it. */
  links: Set<string>;
  /** Files over `MAX_FILE_BYTES`. */
  large: Set<string>;
  rootAvailable: boolean;
}

/** Whether what is in the folder at `abs` is looked at: never the Library's sync
 *  sidecars, nor what is kept out of sync. */
function isWalked(abs: string): boolean {
  const library = libraryRoot();
  if (abs === library || abs.startsWith(library + "/")) return false;
  return folderPolicyForPath(abs).sync;
}

/** The files in the folder that had been exchanged for others, or were about to
 *  be, when Yore was stopped (`isExchanged`), by their paths in it. */
export async function leftExchanged(
  localRoot: string,
  ignore: SyncIgnoreMatcher,
): Promise<string[]> {
  const left: string[] = [];
  async function walk(abs: string): Promise<void> {
    if (!isWalked(abs)) return;
    // (One that cannot be listed is told of by the look at all files.)
    const entries = await list(abs, { hidden: true }).catch(() => []);
    for (const entry of entries) {
      const path = String(entry.path);
      const rel = relFromRoot(localRoot, path);
      if (!rel || !sanitizeRelPath(rel) || entry.linkTarget) continue;
      if (entry.type !== "folder") {
        if (isExchanged(basename(rel))) left.push(rel);
      } else if (!ignore.isIgnored(rel, true)) await walk(path);
    }
  }
  await walk(localRoot);
  return left;
}

/** Two seconds, FAT's step, and as long as it may take until a save is heard of. */
const JUST_SAVED_MS = 10_000;

/** Whether the time that a file has still says that it was not saved again. A
 *  second save in one step of FAT leaves it as it was. */
const isTimeEnough = (mtime: number): boolean =>
  !Number.isInteger(mtime / 1000) || Math.abs(Date.now() - mtime) > JUST_SAVED_MS;

export async function walkLocalTree(
  localRoot: string,
  peer: string,
  seqFor: (relPath: string) => number,
  prior: Readonly<Record<string, SyncEntry>> = {},
  ignore: SyncIgnoreMatcher = EMPTY_SYNC_IGNORE,
): Promise<LocalTreeScan> {
  const out = new Map<string, SyncEntry>();
  const unavailable = new Set<string>();
  const links = new Set<string>();
  const large = new Set<string>();
  async function walk(abs: string): Promise<void> {
    if (!isWalked(abs)) return;
    let entries: Awaited<ReturnType<typeof list>>;
    try {
      entries = await list(abs);
    } catch (err) {
      const rel = relFromRoot(localRoot, abs);
      unavailable.add(rel ?? "");
      console.warn("[folder-sync/manifest] list failed", abs, err);
      return;
    }
    for (const e of entries) {
      const rel = relFromRoot(localRoot, e.path as string);
      if (rel == null || rel === "") continue;
      if (!sanitizeRelPath(rel) || isOwnName(rel)) continue;
      if (e.linkTarget) {
        if (!ignore.isIgnored(rel, e.type === "folder")) links.add(rel);
        continue;
      }
      if (e.type === "folder") {
        if (ignore.isIgnored(rel, true)) continue;
        out.set(rel, {
          path: rel,
          type: "folder",
          size: 0,
          mtime: Number(e.modifiedAt) || Date.now(),
          hash: "",
          peer,
          seq: seqFor(rel),
        });
        await walk(e.path as string);
        continue;
      }
      if (ignore.isIgnored(rel, false)) continue;
      const listedSize = typeof e.size === "number" ? e.size : null;
      const listedMtime = typeof e.modifiedAt === "number" ? e.modifiedAt : null;
      if (listedSize !== null && listedSize > MAX_FILE_BYTES) {
        large.add(rel);
        continue;
      }
      const prev = propertyAt(prior, rel);
      if (
        prev &&
        !prev.deleted &&
        prev.type === "file" &&
        listedSize !== null &&
        listedMtime !== null &&
        listedMtime > 0 &&
        prev.size === listedSize &&
        prev.mtime === listedMtime &&
        isTimeEnough(listedMtime)
      ) {
        out.set(rel, { ...prev, peer, seq: seqFor(rel) });
        continue;
      }
      try {
        const blob = await readBlob(e.path as string);
        if (blob.size > MAX_FILE_BYTES) {
          large.add(rel);
          continue;
        }
        const hash = await sha256Blob(blob);
        out.set(rel, {
          path: rel,
          type: "file",
          size: blob.size,
          mtime: Number(e.modifiedAt) || Date.now(),
          hash,
          peer,
          seq: seqFor(rel),
        });
      } catch (err) {
        unavailable.add(rel);
        console.warn("[folder-sync/manifest] hash failed", e.path, err);
      }
    }
  }
  try {
    const root = await stat(localRoot);
    if (!root || root.type !== "folder") {
      return { entries: out, unavailable, links, large, rootAvailable: false };
    }
  } catch {
    return { entries: out, unavailable, links, large, rootAvailable: false };
  }
  await walk(localRoot);
  return { entries: out, unavailable, links, large, rootAvailable: !unavailable.has("") };
}
