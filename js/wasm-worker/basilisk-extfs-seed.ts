// basilisk-extfs-seed.ts — flatten a host folder into ExtFS seed entries.
// Pure leaf (no VFS import) so bun tests can feed synthetic trees. The
// Machines backend walks /Home/Documents via vfs and passes the result into
// the worker's preRun as MEMFS files under /Shared.

export interface ExtfsSeedFile {
  /** Path relative to the ExtFS root, using `/` separators (no leading slash). */
  relPath: string;
  bytes: Uint8Array;
}

export interface ExtfsSeedOpts {
  /** Skip individual files larger than this (bytes). Default 2 MiB. */
  maxFileBytes?: number;
  /** Cap total seeded bytes. Default 16 MiB. */
  maxTotalBytes?: number;
  /** Max directory depth. Default 8. */
  maxDepth?: number;
}

export interface ExtfsSeedEntry {
  path: string;
  type: "folder" | "file";
  /** Present for files when the walker could read them. */
  bytes?: Uint8Array;
  name?: string;
}

/**
 * Walk a synthetic tree (or a vfs-shaped list callback result) into seed
 * files. `list(path)` returns immediate children; `read(path)` returns file
 * bytes or null to skip.
 */
export async function collectExtfsSeed(
  rootPath: string,
  list: (path: string) => Promise<ExtfsSeedEntry[]>,
  read: (path: string) => Promise<Uint8Array | null>,
  opts: ExtfsSeedOpts = {},
): Promise<ExtfsSeedFile[]> {
  const maxFile = opts.maxFileBytes ?? 2 * 1024 * 1024;
  const maxTotal = opts.maxTotalBytes ?? 16 * 1024 * 1024;
  const maxDepth = opts.maxDepth ?? 8;
  const out: ExtfsSeedFile[] = [];
  let total = 0;

  async function walk(path: string, prefix: string, depth: number): Promise<void> {
    if (depth > maxDepth || total >= maxTotal) return;
    let entries: ExtfsSeedEntry[];
    try {
      entries = await list(path);
    } catch {
      return;
    }
    for (const e of entries) {
      if (total >= maxTotal) return;
      const name = e.name ?? e.path.split("/").pop() ?? "file";
      if (e.type === "folder") {
        await walk(e.path, prefix ? `${prefix}/${name}` : name, depth + 1);
        continue;
      }
      if (e.type !== "file") continue;
      try {
        const bytes = e.bytes ?? (await read(e.path));
        if (!bytes || bytes.byteLength > maxFile) continue;
        if (total + bytes.byteLength > maxTotal) return;
        total += bytes.byteLength;
        out.push({
          relPath: prefix ? `${prefix}/${name}` : name,
          bytes,
        });
      } catch {
        /* skip unreadable */
      }
    }
  }

  await walk(rootPath, "", 0);
  return out;
}
