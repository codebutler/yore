// Archiver engine — a thin wrapper over the vendored libarchive.js WASM
// port (vendor/libarchive/). Turns a Blob/File into a navigable, lazily
// extractable archive handle. App-only (depends on a Worker + WASM + Blob,
// so it can't run under `bun test`); the pure tree-grouping logic lives in
// `tree.js` next door, which IS headless-testable.
//
// libarchive.js spawns a module worker (worker-bundle.js) that loads
// libarchive.wasm — both resolve sibling-relative to the vendored
// libarchive.mjs, so the default Archive.init() (no workerUrl) is correct
// here and everything stays same-origin under COOP/COEP isolation.

import { Archive } from "../../../vendor/libarchive/libarchive.mjs";

let inited = false;
function ensureInit() {
  if (inited) return;
  Archive.init();
  inited = true;
}

// Normalize a libarchive lastModified value to epoch-milliseconds.
// extractSingleFile in the lib divides the raw value by 1e6 to build a
// File, so the listing value is microseconds; older builds hand back
// seconds. Pick the interpretation that lands in a sane date range.
function toMillis(raw: number) {
  if (!raw || typeof raw !== "number" || !isFinite(raw)) return 0;
  // microseconds (e.g. 1.7e15) → ms
  if (raw > 1e14) return Math.round(raw / 1000);
  // seconds (e.g. 1.7e9) → ms
  if (raw < 1e11) return Math.round(raw * 1000);
  // already ms
  return Math.round(raw);
}

// Open a Blob/File as an archive. Returns a handle (see makeHandle).
// Throws if libarchive can't recognize the container.
export async function openArchive(blob: Blob) {
  ensureInit();
  const archive = await Archive.open(blob);
  return makeHandle(archive);
}

// Raw per-entry shape returned by libarchive.js's Archive#getFilesArray():
// `file` is either a placeholder string (directory marker) or a real File.
type ArchiveRawEntry = {
  file: string | { name: string; size?: number; lastModified?: number };
  path?: string;
};

function makeHandle(archive: {
  getFilesArray: () => any;
  hasEncryptedData: () => any;
  usePassword: (arg0: any) => any;
  close: () => void;
}) {
  let entries: null = null;

  // Flat leaf list: one row per file in the archive. `dir` is the
  // folder path within the archive (no leading slash, trailing slash
  // dropped); `path` is the full archive-relative path; `ref` is the
  // libarchive CompressedFile whose .extract() yields a real File.
  async function list() {
    if (entries) return entries;
    const raw = await archive.getFilesArray();
    entries = raw.map(({ file, path }: ArchiveRawEntry) => {
      // Normalize the folder path: drop "." segments and a leading "./"
      // (tar archives commonly prefix every entry with "./", which would
      // otherwise surface as a bogus "." root folder), and any leading
      // slash. Result: "" at root, "src/lib" for nested.
      const dir = String(path || "")
        .split("/")
        .filter((s) => s && s !== ".")
        .join("/");
      const name = typeof file === "string" ? file : file.name;
      const size = typeof file === "string" ? 0 : file.size || 0;
      const mtime = typeof file === "string" ? 0 : toMillis(file.lastModified || 0);
      return {
        name,
        size,
        mtime,
        dir,
        path: dir ? `${dir}/${name}` : name,
        ref: typeof file === "string" ? null : file,
      };
    });
    return entries;
  }

  // Extract one listed entry to a real File (bytes pulled on demand).
  async function extractFile(entry: { ref: { extract: () => any } }) {
    if (!entry || !entry.ref) throw new Error("Nothing to extract");
    return entry.ref.extract();
  }

  async function hasEncryptedData() {
    try {
      return !!(await archive.hasEncryptedData());
    } catch {
      return false;
    }
  }

  async function usePassword(pw: any) {
    await archive.usePassword(pw);
    entries = null; // re-list once unlocked
  }

  function close() {
    try {
      archive.close();
    } catch {
      /* already closed / terminated */
    }
  }

  return { list, extractFile, hasEncryptedData, usePassword, close };
}
