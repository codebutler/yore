// Walk a local sync root into SyncEntry records.

import { list, readBlob, stat } from "../../sdk/system/files.ts";
import { sha256Blob } from "./hash.ts";
import { LIBRARY_ROOT, type SyncEntry } from "./protocol.ts";
import { relFromRoot, sanitizeRelPath } from "./paths.ts";

export async function walkLocalTree(
  localRoot: string,
  peer: string,
  seqFor: (relPath: string) => number,
): Promise<Map<string, SyncEntry>> {
  const out = new Map<string, SyncEntry>();
  async function walk(abs: string): Promise<void> {
    // Never walk the Library sync sidecars even if nested somehow.
    if (abs === LIBRARY_ROOT || abs.startsWith(LIBRARY_ROOT + "/")) return;
    let entries: Awaited<ReturnType<typeof list>>;
    try {
      entries = await list(abs);
    } catch {
      return;
    }
    for (const e of entries) {
      const rel = relFromRoot(localRoot, e.path as string);
      if (rel == null || rel === "") continue;
      if (!sanitizeRelPath(rel)) continue;
      if (e.type === "folder") {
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
      try {
        const blob = await readBlob(e.path as string);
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
        console.warn("[folder-sync/manifest] hash failed", e.path, err);
      }
    }
  }
  try {
    await stat(localRoot);
  } catch {
    return out;
  }
  await walk(localRoot);
  return out;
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
