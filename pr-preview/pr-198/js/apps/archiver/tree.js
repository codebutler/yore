// Pure archive-tree helpers for the Archiver app. No DOM / Worker / Blob
// here so it imports cleanly under `bun test` (see tree.test.js). The
// engine (engine.js) produces a flat list of leaf entries:
//   { name, size, mtime, dir, path, ref }
// where `dir` is the archive-relative folder path ("" at root, e.g.
// "src/lib"). These helpers turn that flat list into the WinRAR-style
// folder navigation the UI renders.

// Split a folder path into clean segments ("" / "/" → []).
export function segs(dir) {
  return String(dir || "")
    .split("/")
    .filter(Boolean);
}

// Immediate children of the folder at `cwd` (an array of path segments).
// Returns folders (aggregated: file count + total uncompressed size of
// everything beneath them) and the files that live directly in `cwd`.
// Folder + file names are each sorted case-insensitively.
export function childrenOf(entries, cwd) {
  const prefix = cwd.length ? cwd.join("/") + "/" : "";
  const folders = new Map(); // name → { name, count, size }
  const files = [];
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
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  return {
    folders: [...folders.values()].sort(byName),
    files: files.sort(byName),
  };
}

// Whole-archive rollup for the status bar.
export function summarize(entries) {
  let size = 0;
  for (const e of entries) size += e.size || 0;
  return { count: entries.length, size };
}

// Human-readable byte size (1023 B, 4.2 KB, 1.5 MB, …).
export function formatSize(bytes) {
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
export function typeLabel(name) {
  const m = /\.([^.]+)$/.exec(name);
  if (!m) return "File";
  return `${m[1].toUpperCase()} File`;
}
