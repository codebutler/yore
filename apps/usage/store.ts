// Disk Usage store — the VFS scanner + reactive scan state. The vfs module
// is dynamic-imported inside scan() (it pulls in app-registry and friends),
// so this module stays importable headless alongside usage-model.ts.

import { signal } from "../../sdk/std/signal.ts";
import type { UsageNode } from "./usage-model.ts";

export interface ScanRoot {
  /** "home" for the home folder, else a VFS path. */
  value: string;
  label: string;
}

// /Neighbors is deliberately not scannable: listing it fires P2P requests to
// every peer and can hang offline. It's also skipped inside a "/" scan.
export const SCAN_ROOTS: ReadonlyArray<ScanRoot> = [
  { value: "home", label: "Home Folder" },
  { value: "/", label: "Entire System" },
];

export const rootNode = signal<UsageNode | null>(null);
export const scanRoot = signal<string>("home");
export const scanning = signal(false);
export const scannedFolders = signal(0);
export const scanError = signal<string | null>(null);

// Minimal structural view of a VFS directory entry (sdk/system/files.js list()).
interface FileEntry {
  path: string;
  name: string;
  type: string;
  size?: number;
  modifiedAt?: number;
  body?: string;
  file?: string;
}

// How many `file:`-backed records (seeded music/movies — a URL reference,
// no stored byte count) a single scan will resolve by actually reading the
// blob. Bounded so an "Entire System" scan can't turn into hundreds of
// fetches; anything past the cap counts 0 like other unknowable entries.
const MAX_BLOB_RESOLVES = 400;

// Best-effort byte count — the same ladder properties-window.js uses. Static
// read-only entries (bundled app rows etc.) carry none of these and count 0;
// resolving them would mean a readBlob per file, which isn't worth it here.
function entrySize(e: FileEntry): number {
  if (typeof e.size === "number") return e.size;
  if (typeof e.body === "string") return e.body.length;
  return 0;
}

const MAX_DEPTH = 24;

let scanSeq = 0;

/** Scan `root` (a SCAN_ROOTS value) into a fresh UsageNode tree and publish
 *  it. A newer scan supersedes an in-flight one (the stale walk's result is
 *  dropped). */
export async function scan(root: string): Promise<void> {
  const seq = ++scanSeq;
  scanRoot.set(root);
  scanning.set(true);
  scannedFolders.set(0);
  scanError.set(null);
  try {
    const vfs = await import("../../sdk/system/files.ts");
    const rootPath = root === "home" ? vfs.folder("home") : root;
    let folders = 0;
    let blobResolves = 0;
    const resolveSize = async (e: FileEntry): Promise<number> => {
      const direct = entrySize(e);
      if (direct > 0 || typeof e.file !== "string" || blobResolves >= MAX_BLOB_RESOLVES) {
        return direct;
      }
      blobResolves++;
      try {
        const blob = (await vfs.readBlob(e.path)) as { size: number };
        return blob.size;
      } catch {
        return 0;
      }
    };
    const walk = async (path: string, name: string, depth: number): Promise<UsageNode> => {
      let entries: FileEntry[] = [];
      try {
        entries = (await vfs.list(path)) as FileEntry[];
      } catch {
        // Unreadable folder — report it as empty rather than failing the scan.
      }
      if (seq !== scanSeq) throw new StaleScan();
      folders++;
      if (folders % 20 === 0) scannedFolders.set(folders);
      const children: UsageNode[] = [];
      let size = 0;
      let items = 0;
      for (const e of entries) {
        // Aliases are pointers, not content; following them would double-count
        // (or loop). /Neighbors is P2P — see SCAN_ROOTS.
        if (e.type === "alias" || e.path === "/Neighbors") continue;
        if (e.type === "folder" && depth < MAX_DEPTH) {
          const child = await walk(e.path, e.name, depth + 1);
          child.modifiedAt ??= e.modifiedAt ?? null;
          children.push(child);
          size += child.size;
          items += child.items + 1;
        } else {
          const bytes = await resolveSize(e);
          children.push({
            path: e.path,
            name: e.name,
            isFolder: false,
            size: bytes,
            items: 0,
            modifiedAt: e.modifiedAt ?? null,
            children: [],
          });
          size += bytes;
          items += 1;
        }
      }
      children.sort((a, b) => b.size - a.size);
      return { path, name, isFolder: true, size, items, modifiedAt: null, children };
    };
    const rootName = SCAN_ROOTS.find((r) => r.value === root)?.label ?? rootPath;
    const tree = await walk(rootPath, rootName, 0);
    const rootStat = (await vfs.stat(rootPath).catch(() => null)) as FileEntry | null;
    tree.modifiedAt = rootStat?.modifiedAt ?? null;
    if (seq !== scanSeq) return;
    scannedFolders.set(folders);
    rootNode.set(tree);
  } catch (err) {
    if (err instanceof StaleScan || seq !== scanSeq) return;
    scanError.set(err instanceof Error ? err.message : String(err));
  } finally {
    if (seq === scanSeq) scanning.set(false);
  }
}

class StaleScan extends Error {
  constructor() {
    super("superseded scan");
  }
}
