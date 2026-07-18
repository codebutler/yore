// Pure archive-tree helpers for the Archiver app. No DOM / Worker / Blob
// here so it imports cleanly under `bun test` (see tree.test.ts). The
// engine (engine.js) produces a flat list of leaf entries:
//   { name, size, mtime, dir, path, ref }
// where `dir` is the archive-relative folder path ("" at root, e.g.
// "src/lib"). These helpers turn that flat list into the WinRAR-style
// folder navigation the UI renders.

// Classic Mac metadata carried by StuffIt entries (the engine's stuffit
// path sets it; libarchive entries leave it undefined). When present with a
// resource fork, the extractor writes a Mac record (forks.rsrc + macType/
// macCreator) instead of a plain file — see store.ts's doExtract.
export interface MacForkInfo {
  type: string; // OSType (may be "" when unset)
  creator: string;
  finderFlags: number;
  rsrcLen: number; // uncompressed resource-fork length
}

export interface ArchiveEntry {
  name: string;
  size?: number;
  mtime?: number;
  dir: string;
  path: string;
  // The engine's per-entry extractable ref — opaque here, unused by the
  // pure tree helpers.
  ref?: unknown;
  // Classic Mac forks/Finder info, when the archive carries them (StuffIt).
  mac?: MacForkInfo;
}

export interface FolderRollup {
  name: string;
  count: number;
  size: number;
}

// Archive display/base name with its extension stripped ("foo.tar.gz" →
// "foo.tar"; empty → "archive"). Used to name the wrap folder Extract
// creates.
export function baseNameNoExt(name: string): string {
  return String(name || "archive").replace(/\.[^.]+$/, "") || "archive";
}

// Split a folder path into clean segments ("" / "/" → []).
export function segs(dir: string | null | undefined): string[] {
  return String(dir || "")
    .split("/")
    .filter(Boolean);
}

// Immediate children of the folder at `cwd` (an array of path segments).
// Returns folders (aggregated: file count + total uncompressed size of
// everything beneath them) and the files that live directly in `cwd`.
// Folder + file names are each sorted case-insensitively.
export function childrenOf(
  entries: ArchiveEntry[],
  cwd: string[],
): { folders: FolderRollup[]; files: ArchiveEntry[] } {
  const prefix = cwd.length ? cwd.join("/") + "/" : "";
  const folders = new Map<string, FolderRollup>();
  const files: ArchiveEntry[] = [];
  for (const e of entries) {
    const full = e.path;
    if (!full.startsWith(prefix)) continue;
    const rest = full.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash === -1) {
      // Leaf directly in cwd.
      files.push(e);
    } else {
      // Lives in a subfolder — aggregate onto the first segment.
      const name = rest.slice(0, slash);
      let f = folders.get(name);
      if (!f) {
        f = { name, count: 0, size: 0 };
        folders.set(name, f);
      }
      f.count += 1;
      f.size += e.size || 0;
    }
  }
  const byName = (a: { name: string }, b: { name: string }) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  return {
    folders: [...folders.values()].sort(byName),
    files: files.sort(byName),
  };
}

// Distinct top-level item names in the archive — the first path segment
// of every entry (a root-level file contributes its own name; anything
// nested contributes its top folder). Drives the "Extract" heuristic:
// a single top-level item means the archive already provides its own
// container (a lone file, or one wrapping folder), so it extracts
// alongside the archive; more than one means wrap them in a new folder
// named after the archive so extraction never scatters loose files.
export function topLevelNames(entries: ArchiveEntry[]): string[] {
  const seen = new Set<string>();
  for (const e of entries) {
    const first = e.dir ? segs(e.dir)[0] : e.name;
    if (first) seen.add(first);
  }
  return [...seen];
}

// Whole-archive rollup for the status bar.
export function summarize(entries: ArchiveEntry[]): { count: number; size: number } {
  let size = 0;
  for (const e of entries) size += e.size || 0;
  return { count: entries.length, size };
}

// Human-readable byte size (1023 B, 4.2 KB, 1.5 MB, …).
export function formatSize(bytes: number): string {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

// Coarse file-type label from the extension, WinZip "Type" column style.
export function typeLabel(name: string): string {
  const m = /\.([^.]+)$/.exec(name);
  if (!m) return "File";
  return `${m[1].toUpperCase()} File`;
}
