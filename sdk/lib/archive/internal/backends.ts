// The two archive backends behind sdk/lib/archive.ts: the vendored
// libarchive.js WASM port (vendor/libarchive/: zip, tar, 7z, rar, …) and the
// StuffIt decoder (sdk/platform/vendors/stuffit/). Each turns a Blob into a
// flat list of leaf entries whose bytes are pulled on demand. Each runs its
// wasm in a module worker.
//
// libarchive's worker (worker-bundle.js), which loads the libarchive.wasm
// beside it, is started here, by a name a packaged app's build can read: it
// compiles in only the workers it finds so.

import { YoreError } from "../../../std/errors.ts";
import { promiseFrom } from "../../../std/promise.ts";
import { Archive } from "../../../../vendor/libarchive/libarchive.mjs";
import {
  openStuffit,
  isStuffit,
  macTimeToMillis,
} from "../../../platform/vendors/stuffit/index.ts";
import { isRealOsType } from "./entry-type.ts";

/** Classic Mac metadata a StuffIt entry carries. */
export interface MacInfo {
  type: string;
  creator: string;
  finderFlags: number;
  rsrcLen: number;
}

/** One listed leaf entry, with the backend's own extractable ref. */
export interface BackendEntry {
  name: string;
  size: number;
  mtime: number;
  dir: string;
  path: string;
  ref: unknown;
  mac?: MacInfo;
}

/** What both backends expose. */
export interface Backend {
  list(): Promise<BackendEntry[]>;
  extract(entry: BackendEntry): Promise<Uint8Array<ArrayBuffer>>;
  resourceFork(entry: BackendEntry): Promise<Uint8Array<ArrayBuffer> | null>;
  hasEncryptedData(): Promise<boolean>;
  /** The password later reads use; null forgets it. */
  usePassword(password: string | null): Promise<void>;
  close(): void;
}

/** What bytes that are no archive fail with, when their files are asked for. */
export const notAnArchive = (): YoreError =>
  new YoreError("This is not an archive that can be read.", "UNSUPPORTED");

/** What reading an encrypted file fails with: no password yet, or a wrong one. */
export const encryptedError = (wrongPassword: boolean, cause?: unknown): YoreError =>
  new YoreError(
    wrongPassword ? "The archive's password is not right." : "The archive needs its password.",
    "ENCRYPTED",
    { cause },
  );

/** libarchive's own words for a password it lacks ("Passphrase required for
 *  this entry") or that is wrong ("Incorrect passphrase"), as the error code a
 *  program tests. Anything else is passed on, encryption libarchive cannot
 *  read (7z, rar) included: no password helps there. */
function readError(error: unknown): unknown {
  const message = error instanceof Error ? error.message : "";
  if (!/passphrase/i.test(message)) return error;
  return encryptedError(/incorrect/i.test(message), error);
}

async function openLibarchive(blob: Blob): Promise<Backend> {
  const worker = new Worker(
    new URL("../../../../vendor/libarchive/worker-bundle.js", import.meta.url),
    { type: "module" },
  );
  // libarchive.js only waits for the worker's answers: one that cannot start
  // gives none.
  const failed = new Promise<never>((_, reject) => {
    worker.addEventListener("error", (event) => {
      reject(new Error(`The archive reader stopped: ${event.message}`));
    });
  });
  Archive.init({ getWorker: () => worker });
  try {
    return makeHandle(await Promise.race([Archive.open(blob), failed]), blob.size);
  } catch (error) {
    worker.terminate();
    throw error;
  }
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

// Open a Blob/File as an archive. Returns a handle (see makeHandle /
// makeStuffitHandle). Throws if the container can't be recognized.
//
// StuffIt (.sit) is sniffed by magic and routed to the vendored wasm decoder
// (sdk/platform/vendors/stuffit/) — libarchive has no StuffIt support — so classic Mac forks
// survive extraction. Everything else goes through libarchive.
export async function openBackend(blob: Blob): Promise<Backend> {
  if (await isStuffit(blob)) {
    return makeStuffitHandle(await openStuffit(blob));
  }
  return openLibarchive(blob);
}

type SitHandle = Awaited<ReturnType<typeof openStuffit>>;

// Adapt a StuffIt handle to the same surface the store consumes from the
// libarchive handle (list / extractFile / hasEncryptedData / usePassword /
// close), plus extractResourceFork for the Mac fork. `ref` carries the
// entry's index into the wasm archive; `mac` carries Finder info + fork size.
function makeStuffitHandle(sit: SitHandle): Backend {
  let entries: BackendEntry[] | null = null;

  function list(): Promise<BackendEntry[]> {
    if (entries) return Promise.resolve(entries);
    const out: BackendEntry[] = [];
    sit.entries.forEach((meta, index) => {
      // Folder marker entries are implied by child paths (childrenOf derives
      // the tree), so skip them — an empty folder is simply not recreated.
      if (meta.isFolder) return;
      const full = meta.name.replace(/^\/+/, "");
      const slash = full.lastIndexOf("/");
      const dir = slash >= 0 ? full.slice(0, slash) : "";
      const name = (slash >= 0 ? full.slice(slash + 1) : full) || "Untitled";
      const hasMac = meta.rsrcLen > 0 || isRealOsType(meta.macType);
      out.push({
        name,
        // Total content size = both forks. Classic Mac files often store all
        // their bytes in the resource fork (dataLen 0), so using dataLen alone
        // showed "0 B" for real, non-empty files (apps, images, sounds).
        size: meta.dataLen + meta.rsrcLen,
        mtime: macTimeToMillis(meta.mtimeMac),
        dir,
        path: dir ? `${dir}/${name}` : name,
        ref: { index },
        mac: hasMac
          ? {
              type: meta.macType,
              creator: meta.macCreator,
              finderFlags: meta.finderFlags,
              rsrcLen: meta.rsrcLen,
            }
          : undefined,
      });
    });
    entries = out;
    return Promise.resolve(entries);
  }

  async function extract(entry: BackendEntry): Promise<Uint8Array<ArrayBuffer>> {
    const ref = entry.ref as { index: number } | undefined;
    if (!ref) throw new Error("Nothing to extract");
    return sit.fork(ref.index, 0);
  }

  // The resource fork's raw bytes, or null when the entry has none.
  async function resourceFork(entry: BackendEntry): Promise<Uint8Array<ArrayBuffer> | null> {
    const ref = entry.ref as { index: number } | undefined;
    if (!ref || !entry.mac || !entry.mac.rsrcLen) return null;
    return sit.fork(ref.index, 1);
  }

  return {
    list,
    extract,
    resourceFork,
    hasEncryptedData: () => promiseFrom(() => false),
    usePassword() {
      return promiseFrom((): void => {
        throw new Error("Encrypted StuffIt archives aren’t supported");
      });
    },
    close: () => {
      sit.close();
    },
  };
}

// Structural view of libarchive.js's CompressedFile handle (the `R` class in
// vendor/libarchive/libarchive.mjs) — a lazy per-entry accessor whose
// .extract() pulls the real bytes on demand.
type ArchiveFileRef = {
  name: string;
  size?: number;
  lastModified?: number;
  extract: () => Promise<File>;
};

// Raw per-entry shape returned by libarchive.js's Archive#getFilesArray():
// `file` is either a placeholder string (directory marker) or a real
// CompressedFile ref.
type ArchiveRawEntry = {
  file: string | ArchiveFileRef;
  path?: string;
};

function makeHandle(
  archive: {
    getFilesArray: () => Promise<ArchiveRawEntry[]>;
    // null: libarchive cannot tell for this format.
    hasEncryptedData: () => Promise<boolean | null>;
    usePassword: (password: string | null) => Promise<void>;
    close: () => void;
  },
  size: number,
): Backend {
  let entries: BackendEntry[] | null = null;

  // Flat leaf list: one row per file in the archive. `dir` is the
  // folder path within the archive (no leading slash, trailing slash
  // dropped); `path` is the full archive-relative path; `ref` is the
  // libarchive CompressedFile whose .extract() yields a real File.
  async function list(): Promise<BackendEntry[]> {
    if (entries) return entries;
    let raw: ArchiveRawEntry[];
    try {
      raw = await archive.getFilesArray();
    } catch (error) {
      throw readError(error);
    }
    if (!raw.length) await refuseUnreadable();
    entries = raw.map(({ file, path }) => {
      // Normalize the folder path: drop "." segments and a leading "./"
      // (tar archives commonly prefix every entry with "./", which would
      // otherwise surface as a bogus "." root folder), and any leading
      // slash. Result: "" at root, "src/lib" for nested.
      const dir = (path || "")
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

  // libarchive lists no files both for an empty archive and for one it cannot
  // read. Only the next question tells them apart: it fails when the bytes are
  // no archive, and is true when the listing itself is encrypted (7z).
  async function refuseUnreadable(): Promise<void> {
    let locked: boolean | null = null;
    let recognised = size > 0;
    try {
      locked = await archive.hasEncryptedData();
    } catch {
      recognised = false;
    }
    if (!recognised) throw notAnArchive();
    if (locked)
      throw new YoreError("This archive is encrypted in a way that cannot be read.", "UNSUPPORTED");
  }

  // Extract one listed entry's bytes (pulled on demand).
  async function extract(entry: BackendEntry): Promise<Uint8Array<ArrayBuffer>> {
    const ref = entry.ref as ArchiveFileRef | null;
    if (!ref) throw new Error("Nothing to extract");
    try {
      return new Uint8Array(await (await ref.extract()).arrayBuffer());
    } catch (error) {
      throw readError(error);
    }
  }

  async function hasEncryptedData(): Promise<boolean> {
    try {
      return (await archive.hasEncryptedData()) === true;
    } catch {
      return false;
    }
  }

  async function usePassword(pw: string | null): Promise<void> {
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

  return {
    list,
    extract,
    resourceFork: () => promiseFrom(() => null),
    hasEncryptedData,
    usePassword,
    close,
  };
}
