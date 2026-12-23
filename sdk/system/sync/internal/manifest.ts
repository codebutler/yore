import { propertyAt } from "../../../std/record.ts";
// Walk a local sync root into SyncEntry records.

import { list, readBlob, stat } from "../../files.ts";
import { folderPolicyForPath } from "../../files/policy.ts";
import { sha256Blob } from "./hash.ts";
import { MAX_FILE_BYTES, type SyncEntry } from "./protocol.ts";
import { libraryRoot } from "./folders.ts";
import { joinRoot, relFromRoot, sanitizeRelPath } from "./paths.ts";
import {
  compileSyncIgnore,
  EMPTY_SYNC_IGNORE,
  SYNC_IGNORE_FILE,
  type SyncIgnoreMatcher,
} from "./ignore.ts";

export interface LocalTreeScan {
  entries: Map<string, SyncEntry>;
  /** Paths (including directory prefixes) that were present but could not be scanned. */
  unavailable: Set<string>;
  rootAvailable: boolean;
}

/** Load and compile `${localRoot}/.syncignore`, or an empty matcher when absent. */
export async function loadSyncIgnore(localRoot: string): Promise<SyncIgnoreMatcher> {
  try {
    const ignorePath = joinRoot(localRoot, SYNC_IGNORE_FILE);
    const st = await stat(ignorePath);
    if (!st || st.type !== "file") return EMPTY_SYNC_IGNORE;
    const blob = await readBlob(ignorePath);
    return compileSyncIgnore(await blob.text());
  } catch {
    return EMPTY_SYNC_IGNORE;
  }
}

export async function walkLocalTree(
  localRoot: string,
  peer: string,
  seqFor: (relPath: string) => number,
  prior: Readonly<Record<string, SyncEntry>> = {},
  ignore: SyncIgnoreMatcher = EMPTY_SYNC_IGNORE,
): Promise<LocalTreeScan> {
  const out = new Map<string, SyncEntry>();
  const unavailable = new Set<string>();
  async function walk(abs: string): Promise<void> {
    // Never walk the Library sync sidecars or sync-excluded subtrees.
    const library = libraryRoot();
    if (abs === library || abs.startsWith(library + "/")) return;
    if (!folderPolicyForPath(abs).sync) return;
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
      if (!sanitizeRelPath(rel)) continue;
      // What a link leads to is not in the share, and may hold it. It is not
      // gone either: the others keep what they have there.
      if (e.linkTarget) {
        unavailable.add(rel);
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
        unavailable.add(rel);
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
        prev.mtime === listedMtime
      ) {
        out.set(rel, { ...prev, peer, seq: seqFor(rel) });
        continue;
      }
      try {
        const blob = await readBlob(e.path as string);
        if (blob.size > MAX_FILE_BYTES) {
          unavailable.add(rel);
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
      return { entries: out, unavailable, rootAvailable: false };
    }
  } catch {
    return { entries: out, unavailable, rootAvailable: false };
  }
  await walk(localRoot);
  return { entries: out, unavailable, rootAvailable: !unavailable.has("") };
}

export async function hashFileAt(
  absPath: string,
): Promise<{ hash: string; size: number; mtime: number } | null> {
  try {
    const s = await stat(absPath);
    if (!s || s.type === "folder") {
      return s?.type === "folder"
        ? { hash: "", size: 0, mtime: Number(s.modifiedAt) || Date.now() }
        : null;
    }
    const blob = await readBlob(absPath);
    return {
      hash: await sha256Blob(blob),
      size: blob.size,
      mtime: Number(s.modifiedAt) || Date.now(),
    };
  } catch {
    return null;
  }
}
