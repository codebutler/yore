// Pure archive-tree helpers for the Archiver app. No DOM / Worker / Blob
// here so it imports cleanly under `bun test` (see tree.test.ts). An open
// archive (sdk/lib/archive.ts) lists a flat set of leaf entries:
//   { name, size, mtime, dir, path, mac? }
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
export function baseNameNoExt(name: unknown): string {
  const archiveLabel: unknown = name || "archive";
  return String(archiveLabel).replace(/\.[^.]+$/, "") || "archive";
}

// Split a folder path into clean segments ("" / "/" → []).
export function segs(dir: unknown): string[] {
  const archiveDirectory: unknown = dir || "";
  return String(archiveDirectory).split("/").filter(Boolean);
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
export function formatSize(bytes: unknown): string {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${String(n)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${String(v < 10 ? v.toFixed(1) : Math.round(v))} ${String(units[i])}`;
}

export function formatDate(ms: number | undefined): string {
  if (!ms) return "";
  const date = new Date(ms);
  if (isNaN(date.getTime())) return "";
  const part = (value: number) => String(value).padStart(2, "0");
  return `${String(date.getFullYear())}-${part(date.getMonth() + 1)}-${part(date.getDate())} ${part(date.getHours())}:${part(date.getMinutes())}`;
}

// Coarse file-type label from the extension, WinZip "Type" column style.
export function typeLabel(name: string): string {
  const m = /\.([^.]+)$/.exec(name);
  if (!m) return "File";
  const extension = m[1];
  return extension ? `${extension.toUpperCase()} File` : "File";
}

// A real classic-Mac OSType? StuffIt stores "unset" as all-NUL (surfaced as
// "" by the ABI layer) or the Finder placeholder "????"; neither means "this
// file is actually typed". Shared by the engine + store (Finder xattr stamping)
// and entryVisual below.
export function isRealOsType(code: string | undefined): code is string {
  return !!code && code !== "????" && code.trim() !== "";
}

// The extension (lowercased, no dot) or "" — same rule as typeLabel's regex.
function extOf(name: string): string {
  const m = /\.([^.]+)$/.exec(name || "");
  return m?.[1]?.toLowerCase() ?? "";
}

// Coarse visual category → the px-* icon glyph the Name column shows.
type Category = "image" | "text" | "audio" | "video" | "app" | "archive" | "pdf" | "file";
const CATEGORY_ICON: Record<Category, string> = {
  image: "image",
  text: "file-text",
  audio: "music",
  video: "video",
  app: "apple",
  archive: "archive",
  pdf: "file",
  file: "file",
};
// A human label for a Mac-typed file we recognized by category rather than
// extension (classic Mac files often have no extension at all).
const CATEGORY_MAC_LABEL: Record<Category, string> = {
  image: "Picture",
  text: "Text",
  audio: "Sound",
  video: "Movie",
  app: "Application",
  archive: "Archive",
  pdf: "PDF",
  file: "File",
};

// Filename extension → category. Not exhaustive; anything unlisted falls back
// to a generic file glyph (still labelled "<EXT> File" from the extension).
const EXT_CATEGORY: Partial<Record<string, Category>> = {};
const addExts = (cat: Category, exts: string[]) => {
  exts.forEach((e) => (EXT_CATEGORY[e] = cat));
};
addExts("image", [
  "png",
  "jpg",
  "jpeg",
  "gif",
  "bmp",
  "tif",
  "tiff",
  "webp",
  "ico",
  "avif",
  "svg",
  "heic",
  "pict",
  "pct",
  "pntg",
  "psd",
  "tga",
  "icns",
]);
addExts("text", [
  "txt",
  "text",
  "md",
  "markdown",
  "rtf",
  "nfo",
  "log",
  "csv",
  "tsv",
  "json",
  "xml",
  "html",
  "htm",
  "css",
  "js",
  "mjs",
  "ts",
  "yml",
  "yaml",
  "ini",
  "cfg",
  "conf",
  "toml",
  "sh",
  "py",
  "rb",
  "c",
  "h",
  "cpp",
  "java",
  "sql",
  "rs",
  "go",
]);
addExts("audio", ["mp3", "wav", "aif", "aiff", "aifc", "ogg", "oga", "flac", "m4a", "aac"]);
addExts("video", ["mp4", "webm", "mov", "m4v", "ogv", "avi", "mpg", "mpeg"]);
addExts("archive", ["zip", "sit", "sitx", "rar", "7z", "gz", "tar", "tgz", "bz2", "hqx", "cpt"]);
addExts("pdf", ["pdf"]);

// Classic-Mac OSType → category (the fallback when a StuffIt entry has no
// useful extension — "Test Text" (TEXT), "Photo" (PICT/JPEG), an app (APPL)).
// OSTypes are exactly 4 chars, trailing spaces included ("MP3 ", "RTF ").
const OSTYPE_CATEGORY: Partial<Record<string, Category>> = {};
const addTypes = (cat: Category, types: string[]) => {
  types.forEach((t) => (OSTYPE_CATEGORY[t] = cat));
};
addTypes("image", ["PICT", "JPEG", "GIFf", "PNGf", "TIFF", "8BPS", "qtif", "BMPf", "PNTG", "icns"]);
addTypes("text", ["TEXT", "ttro", "utxt", "RTF ", "sEXT"]);
addTypes("audio", ["AIFF", "AIFC", "WAVE", "Sd2f", "ULAW", "MP3 ", "M4A ", "Mp3 "]);
addTypes("video", ["MooV", "MPEG", "M4V ", "AVI "]);
addTypes("app", ["APPL"]);
addTypes("pdf", ["PDF ", "PDF\0"]);

// Icon glyph + Type-column label for one listed file. Prefers the filename
// extension (WinZip-style "JPG File"), then falls back to the classic-Mac
// Finder type StuffIt archives carry (so extension-less Mac files still get a
// meaningful icon + label instead of a bare "File"). Folders/".." are handled
// by the view, not here.
export function entryVisual(entry: ArchiveEntry): { icon: string; type: string } {
  const ext = extOf(entry.name);
  const byExt = ext ? EXT_CATEGORY[ext] : undefined;
  if (ext) {
    return { icon: CATEGORY_ICON[byExt ?? "file"], type: `${ext.toUpperCase()} File` };
  }
  const macType = entry.mac?.type;
  if (isRealOsType(macType)) {
    const cat = OSTYPE_CATEGORY[macType];
    // A recognized category gets a friendly label; an unrecognized-but-real
    // OSType is surfaced verbatim (trimmed) so the column isn't a blank "File".
    return cat
      ? { icon: CATEGORY_ICON[cat], type: CATEGORY_MAC_LABEL[cat] }
      : { icon: "file", type: macType.trim() };
  }
  return { icon: "file", type: "File" };
}
