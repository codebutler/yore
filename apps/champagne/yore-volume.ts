// yore-volume.ts — the whole of Yore as a disk the Mac sees at /Volumes/Yore.
//
// The fork's launcher asks the page for a volume's files (its docs/volumes.md):
// stat, list, read, write, rename and the rest, one call at a time, each
// awaited while the guest waits. This adapter answers them from YoreFS, so a
// document TextEdit saves to /Volumes/Yore/Home/Documents is the same file
// Filer and Yore's own editors show, with its id, its version history and its
// Mac metadata. Paths are YoreFS paths: the volume's "/" is Yore's "/". Only
// what YoreFS lets a program change is writable: EROFS elsewhere, EACCES
// where the user's own rules forbid it (the Trash).
//
// What the volume must keep, and how:
//
// * **File ids.** A persistent map gives each YoreFS id a 32-bit number the
//   first time the guest sees it, never reused (volume-ids.ts). Entries with
//   no YoreFS id (read-only mounts) are keyed by path.
// * **Saving keeps the document.** TextEdit saves by writing a copy beside
//   the document and renaming it over the original; a rename over a file
//   writes the copy's bytes and attributes INTO the original record (its id,
//   icon, desktop position and history stay) and removes the copy. Exchange
//   swaps two records' contents the same way, putting the first back if the
//   second fails.
// * **A deleted document goes to the Trash**, and one that is deleted and
//   made again is the same document (index.ts passes the files through
//   `keepFiles`). So after a remove or a rename a name may have another id.
// * **Bytes are kept the way the record keeps them.** A text record (`body`)
//   stays text while the bytes are UTF-8; its size is its text's byte length,
//   never a stored `size` (editors that save `body` don't update one).
// * **Writes cost what they write.** The guest's writes to a file splice into
//   a lazy Blob (slices of the old content around the new bytes, nothing
//   copied but the new bytes), and the record is patched once, when the
//   guest next does anything else with the file, or 300 ms after its last
//   write. A stat or read in between is answered from those bytes. A file on
//   a computer's disk that is too large to be held in memory is written where
//   it is instead, each write at once.
// * **Extended attributes** are the record's Mac fields and forks, as
//   sdk/system/files/mac.ts lays them out (shared with Executor). A folder's
//   FinderInfo is a FolderInfo (a window rectangle, not type and creator), so
//   it is kept as given.
// * **Times.** YoreFS stamps every write with its own time, so the times the
//   guest sets (utimes), and a write's own time, are kept in a `macTimes`
//   field and reported while the record is unchanged since (judged on
//   YoreFS's clock). No creation time is kept apart.
// * **Names** match whether composed (NFC, Yore's usual) or decomposed (NFD,
//   the Mac's): a lookup tries both, then compares the folder's names.
// * **Dot files** the Mac makes (.TemporaryItems, .Trashes) are hidden from
//   YoreFS listings, and a rename sets it by the new name; the guest still
//   lists them.
//
// The file operations are injected (index.ts passes sdk/system/files.ts), so
// the adapter runs headless under bun test (yore-volume.test.ts).

import { isJoinable, resizeInPlace } from "../../sdk/std/joinable-blob.ts";
import {
  FINDER_INFO_XATTR,
  finderInfoFields,
  finderInfoOf,
  recordForks,
  xattrFork,
  xattrNames,
} from "../../sdk/system/files/mac.ts";
import { createIdMap, type IdMap } from "./volume-ids.ts";

/** Darwin errno numbers the launcher passes to the guest. */
export const errno = {
  EPERM: 1,
  ENOENT: 2,
  EIO: 5,
  EACCES: 13,
  EBUSY: 16,
  EEXIST: 17,
  EXDEV: 18,
  ENOTDIR: 20,
  EISDIR: 21,
  EINVAL: 22,
  ENOSPC: 28,
  EROFS: 30,
  ENOTEMPTY: 66,
  ENOATTR: 93,
} as const;

const ERRNO_BY_CODE: Readonly<Record<string, number>> = errno;

/** A refused call: the launcher answers the guest with `errno`. */
export class VolumeFault extends Error {
  readonly errno: number;
  constructor(code: number, message: string) {
    super(message);
    this.errno = code;
  }
}

/** A YoreFS error as the guest's errno: its `code`, or the code its message starts with. */
export function errnoOf(error: unknown): number {
  if (error instanceof VolumeFault) return error.errno;
  const code =
    error && typeof error === "object" && "code" in error && typeof error.code === "string"
      ? error.code
      : error instanceof Error
        ? (/^(E[A-Z]+)\b/.exec(error.message)?.[1] ?? "")
        : "";
  return ERRNO_BY_CODE[code] ?? errno.EIO;
}

/** A file's attributes, as the launcher wants them. */
export interface VolumeStat {
  id: number;
  dir: boolean;
  mode: number;
  size: number;
  atimeNs: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
  birthtimeNs: bigint;
}

/** One entry of a directory listing. */
export interface VolumeEntry extends VolumeStat {
  name: string;
}

/** A YoreFS entry, as far as the volume reads it. */
type Entry = { [key: string]: unknown };

/** A file open to be changed where it is (Files.openWrite). */
export interface VolumeWriter {
  readonly size: number;
  writeAt(offset: number, data: Uint8Array<ArrayBuffer>): Promise<void>;
  truncate(size: number): Promise<void>;
  /** Waits until what was written is on the disk itself. */
  sync(): Promise<void>;
  close(): Promise<void>;
}

/** A file as the guest began to write it. */
interface VolumeBase {
  readonly modifiedAt?: number | undefined;
  readonly size?: number | undefined;
}

/** The YoreFS operations the volume uses (sdk/system/files.ts). */
export interface VolumeFiles {
  stat(path: string): Promise<Entry | null>;
  list(path: string, options: { hidden?: boolean }): Promise<Entry[]>;
  readBlob(path: string): Promise<Blob>;
  readText(path: string): Promise<string>;
  write(path: string, record: object): Promise<Entry>;
  /** With `base`, new content is refused (ECHANGED) once another program has
   *  changed the file since. */
  patchById(id: string, partial: object, opts?: { readonly base?: VolumeBase }): Promise<Entry>;
  mkdir(path: string): Promise<Entry>;
  remove(path: string): Promise<unknown>;
  move(from: string, to: string, opts?: { readonly overwrite: boolean }): Promise<unknown>;
  /** Opens a file to change it where it is. */
  openWrite(path: string, opts: { readonly append: true }): Promise<VolumeWriter>;
  pathFor(id: string): Promise<string | null>;
  isWritablePath(path: string): boolean;
  isUserReadOnly(path: string): boolean;
}

const TIMES_WINDOW_MS = 2000;
const FLUSH_DELAY_MS = 300;
const RETRY_MS = 10_000;
/** A file that grows past this is saved then: from there on a computer's disk is
 *  written in place, and what is in memory stays small. */
const IN_MEMORY_BYTES = 64 * 1024 * 1024;
const OWN_CHANGE_MS = 3000;
const NS_PER_MS = 1_000_000n;
// A new file with one of these names starts as text, as Yore's editors make
// them, so a Yore editor's save of it (`body`) replaces its bytes.
const TEXT_NAME = /\.(txt|text|md|markdown|rtf|html?|xml|csv|tsv|json|log|ya?ml|ini|conf)$/i;
// A larger file that gets such a name stays bytes: text is held in memory whole.
const TEXT_MAX = 4 * 1024 * 1024;

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const encoder = new TextEncoder();

function isDir(e: Entry): boolean {
  return e.type === "folder";
}

function trim(path: string): string {
  const p = path.replace(/\/+$/, "");
  return p === "" ? "/" : p;
}

function parentOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function join(dir: string, name: string): string {
  return (dir === "/" ? "" : dir) + "/" + name;
}

function within(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(prefix === "/" ? "/" : prefix + "/");
}

// A dot file or folder the Mac makes is hidden in YoreFS, so Filer doesn't show it.
function dotted(path: string): boolean {
  return nameOf(path).startsWith(".");
}

function fault(code: number, what: string, path: string): VolumeFault {
  return new VolumeFault(code, `${what}: ${path}`);
}

/** Bytes as the text a record can keep for them (`body`), else null: they are
 *  not UTF-8, or YoreFS would read the text as a data URL. */
function bodyOf(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return text.startsWith("data:") ? null : text;
  } catch {
    return null;
  }
}

/** Whether the record keeps its bytes as text (`body`, no blob parts). */
function textBacked(e: Entry): boolean {
  const body = str(e.body);
  return (
    body !== null &&
    !body.startsWith("data:") &&
    !(e.blob instanceof Blob) &&
    !Array.isArray(e.blobs)
  );
}

/** The patch that gives `rec` these bytes, kept the way it already keeps them. */
async function contentPatch(rec: Entry, content: Blob): Promise<Record<string, unknown>> {
  if (textBacked(rec) && isJoinable(content)) {
    const text = bodyOf(new Uint8Array(await content.arrayBuffer()));
    if (text !== null) return { body: text };
  }
  const mime = str(rec.mime) ?? "application/octet-stream";
  // (A slice also of a file on the disk, which could not be a part of a new Blob.)
  return { blob: content.slice(0, content.size, mime), blobs: null, size: content.size };
}

/** `content` with `data` at `offset` (zeros fill a gap); only `data` is copied. */
function splice(content: Blob, offset: number, data: Uint8Array<ArrayBuffer>): Blob {
  const parts: BlobPart[] = [content.slice(0, offset)];
  if (offset > content.size) parts.push(new Uint8Array(offset - content.size));
  parts.push(data);
  if (offset + data.length < content.size) parts.push(content.slice(offset + data.length));
  return new Blob(parts);
}

/** `content` cut or zero-filled to `size`. */
function resize(content: Blob, size: number): Blob {
  if (size <= content.size) return content.slice(0, size);
  return new Blob([content, new Uint8Array(size - content.size)]);
}

/** Whether a file was not saved because another program has changed it. */
export function isChanged(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ECHANGED";
}

async function sameBytes(a: Blob, b: Blob): Promise<boolean> {
  if (a.size !== b.size) return false;
  const [x, y] = await Promise.all([a.arrayBuffer(), b.arrayBuffer()]);
  const other = new Uint8Array(y);
  return new Uint8Array(x).every((byte, i) => byte === other[i]);
}

/** A file the guest is writing: its bytes so far, not yet in YoreFS. */
interface Pending {
  readonly path: string;
  readonly id: string;
  entry: Entry;
  content: Blob;
  mtimeNs: bigint;
  timer: ReturnType<typeof setTimeout> | null;
  flushing: Promise<void> | null;
  /** The last try to save it went wrong; another follows. */
  isUnsaved: boolean;
}

/** A file the guest is writing that is too large to be put together anew: each
 *  write goes to where it is, and the guest hears at once when it fails. */
interface InPlace {
  readonly path: string;
  readonly id: string;
  readonly writer: VolumeWriter;
  timer: ReturnType<typeof setTimeout> | null;
}

/** How the volume is set up. */
export interface YoreVolumeOptions {
  /** The disk's name (default "Yore"). */
  name?: string;
  /** YoreFS's clock: what it stamps modifiedAt with (Date.now). */
  now?: () => number;
  /** Told of each call the guest makes, with its path (debugging). */
  trace?: (op: string, path: string, ms: number) => void;
  /** Delay before saving the id map after a change (500 ms). */
  saveDelayMs?: number;
  /** Told that what the guest wrote to a file could not be saved: once, and once
   *  more when it is because another program has changed the file (`isChanged`).
   *  It is kept and tried again. */
  onUnsaved?: (path: string, error: unknown) => void;
  /** Delay before the next try (10 s). */
  retryMs?: number;
}

/** The volume over `files`; its id map is kept in `folder`/volume-ids.json. */
export function createYoreVolume(
  files: VolumeFiles,
  folder: string,
  options: YoreVolumeOptions = {},
) {
  const name = options.name ?? "Yore";
  const now = options.now ?? Date.now;
  const trace = options.trace;
  const mapPath = folder + "/volume-ids.json";
  const ids = createIdMap(
    {
      read: async () => ((await files.stat(mapPath)) ? files.readText(mapPath) : null),
      write: async (text) => {
        await files.mkdir(folder);
        await files.write(mapPath, { type: "txt", body: text, versioning: false });
      },
    },
    options.saveDelayMs,
  );
  const pending = new Map<string, Pending>();
  const own = new Map<string, number>(); // path → when the volume last changed it
  const inPlace = new Map<string, InPlace>();
  const unsynced = new Set<string>(); // ids of files written in place, not yet on the disk itself
  const toldUnsaved = new Map<string, { isChanged: boolean }>(); // by their ids
  let pruned = false;

  function touched(...paths: string[]): void {
    const at = now();
    for (const p of paths) own.set(p, at);
  }

  async function idMap(): Promise<IdMap> {
    const map = await ids.ready();
    if (!pruned && map.persistent) {
      pruned = true;
      void prune(map);
    }
    return map;
  }

  // Lets go of numbers whose YoreFS files are gone (in the background).
  async function prune(map: IdMap): Promise<void> {
    for (const key of map.keys()) {
      if (!key.startsWith("i:")) continue;
      try {
        if ((await files.pathFor(key.slice(2))) === null) map.forget(key);
      } catch {
        // Unknown: keep it.
      }
    }
  }

  const keyFor = (e: Entry, path: string): string => {
    const id = str(e.id);
    return id ? "i:" + id : "p:" + path;
  };

  // ── finding entries, whichever form their names are in ──

  async function find(raw: string): Promise<{ path: string; e: Entry } | null> {
    const path = trim(raw);
    const direct = await files.stat(path);
    if (direct) return { path, e: direct };
    // eslint-disable-next-line no-control-regex -- ASCII names have one form
    if (/^[\x00-\x7f]*$/.test(path) || path === "/") return null;
    for (const form of ["NFC", "NFD"] as const) {
      const other = path.normalize(form);
      if (other === path) continue;
      const e = await files.stat(other);
      if (e) return { path: other, e };
    }
    const parent = await find(parentOf(path));
    if (!parent || !isDir(parent.e)) return null;
    const leaf = nameOf(path).normalize("NFC");
    for (const child of await files.list(parent.path, { hidden: true })) {
      const childName = str(child.name);
      if (childName && childName.normalize("NFC") === leaf)
        return { path: join(parent.path, childName), e: child };
    }
    return null;
  }

  async function entryAt(raw: string): Promise<{ path: string; e: Entry }> {
    const found = await find(raw);
    if (!found) throw fault(errno.ENOENT, "no such file", raw);
    return found;
  }

  // Where a new entry named by `raw` goes: its folder, and its name composed.
  async function newEntry(raw: string): Promise<string> {
    const parent = await find(parentOf(trim(raw)));
    if (!parent) throw fault(errno.ENOENT, "no such folder", parentOf(raw));
    if (!isDir(parent.e)) throw fault(errno.ENOTDIR, "not a folder", parent.path);
    const path = join(parent.path, nameOf(trim(raw)).normalize("NFC"));
    writable(path);
    if (await find(raw)) throw fault(errno.EEXIST, "exists", path);
    return path;
  }

  function writable(path: string): void {
    if (!files.isWritablePath(path)) throw fault(errno.EROFS, "read-only", path);
    if (files.isUserReadOnly(path)) throw fault(errno.EACCES, "locked", path);
  }

  function locked(path: string): boolean {
    return !files.isWritablePath(path) || files.isUserReadOnly(path);
  }

  function idOf(e: Entry, path: string): string {
    const id = str(e.id);
    if (!id) throw fault(errno.EROFS, "not a YoreFS file", path);
    return id;
  }

  // ── sizes and times ──

  async function sizeOf(e: Entry, path: string): Promise<number> {
    if (isDir(e)) return 0;
    if (Array.isArray(e.blobs))
      return e.blobs.reduce((n: number, b) => n + (b instanceof Blob ? b.size : 0), 0);
    if (e.blob instanceof Blob) return e.blob.size;
    if (textBacked(e)) return encoder.encode(str(e.body) ?? "").byteLength;
    return (await files.readBlob(path)).size;
  }

  // The times the guest last set (or a write's own time), while the record is as that left it.
  function guestTimes(e: Entry): { atime: bigint; mtime: bigint } | null {
    const t = e.macTimes;
    if (!t || typeof t !== "object" || !("setAt" in t) || !("mtime" in t) || !("atime" in t))
      return null;
    const setAt = num(t.setAt);
    const at = num(e.modifiedAt);
    const m = str(t.mtime);
    const a = str(t.atime);
    if (setAt === null || at === null || !m || !a || Math.abs(at - setAt) > TIMES_WINDOW_MS)
      return null;
    return { atime: BigInt(a), mtime: BigInt(m) };
  }

  function timesFrom(e: Entry): object | null {
    const t = guestTimes(e);
    return t ? { atime: String(t.atime), mtime: String(t.mtime), setAt: now() } : null;
  }

  async function statOf(e: Entry, path: string, map: IdMap): Promise<VolumeStat> {
    const writing = pending.get(path);
    const modified = BigInt(Math.round(num(e.modifiedAt) ?? 0)) * NS_PER_MS;
    const guest = guestTimes(e);
    const mtime = writing?.mtimeNs ?? guest?.mtime ?? modified;
    const atime = writing?.mtimeNs ?? guest?.atime ?? modified;
    const dir = isDir(e);
    const lock = locked(path);
    return {
      id: map.idFor(keyFor(e, path)),
      dir,
      mode: dir ? (lock ? 0o40555 : 0o40755) : lock ? 0o100444 : 0o100644,
      size: writing ? writing.content.size : await sizeOf(e, path),
      atimeNs: atime,
      mtimeNs: mtime,
      ctimeNs: mtime,
      birthtimeNs: mtime,
    };
  }

  // ── writes in progress ──

  /** The file's bytes, for the guest to change; or the open file, where it is. */
  async function startWriting(raw: string): Promise<Pending | InPlace> {
    const open = inPlace.get(trim(raw));
    if (open) return open;
    const known = pending.get(trim(raw));
    if (known) {
      // What was written before is not on the disk: the guest hears it now.
      if (known.flushing || known.isUnsaved) await flushOne(known);
      const still = pending.get(known.path);
      if (still) return still;
    }
    const { path, e } = await entryAt(raw);
    if (isDir(e)) throw fault(errno.EISDIR, "a folder", path);
    writable(path);
    const content = await files.readBlob(path);
    if (!isJoinable(content)) return openInPlace(path, e);
    const p: Pending = {
      path,
      id: idOf(e, path),
      entry: e,
      content,
      mtimeNs: BigInt(now()) * NS_PER_MS,
      timer: null,
      flushing: null,
      isUnsaved: false,
    };
    pending.set(path, p);
    return p;
  }

  async function openInPlace(path: string, e: Entry): Promise<InPlace> {
    // What the guest once said of its times is over: the disk's are its own.
    if (guestTimes(e)) await files.patchById(idOf(e, path), { macTimes: null });
    const open = inPlace.get(path) ?? {
      path,
      id: idOf(e, path),
      writer: await files.openWrite(path, { append: true }),
      timer: null,
    };
    inPlace.set(path, open);
    return open;
  }

  async function closeInPlace(open: InPlace): Promise<void> {
    if (open.timer) clearTimeout(open.timer);
    inPlace.delete(open.path);
    await open.writer.close();
  }

  async function closeThose(...prefixes: string[]): Promise<void> {
    const those = [...inPlace.values()].filter((open) =>
      prefixes.some((prefix) => within(open.path, trim(prefix))),
    );
    for (const open of those) await closeInPlace(open);
  }

  /** Changes a file: `to` its bytes in memory, or `there` where it is. */
  async function change(
    raw: string,
    to: (content: Blob) => Blob,
    there: (writer: VolumeWriter) => Promise<void>,
  ): Promise<void> {
    const file = await startWriting(raw);
    if ("writer" in file) {
      if (file.timer) clearTimeout(file.timer);
      touched(file.path); // the change is told of while it is made
      unsynced.add(file.id);
      try {
        await there(file.writer);
      } catch (error) {
        await closeInPlace(file).catch(() => {}); // the next write opens it anew
        throw error;
      } finally {
        touched(file.path);
      }
      file.timer = setTimeout(() => {
        void closeInPlace(file).catch((error: unknown) => {
          console.warn(`[champagne] could not close ${file.path}:`, error);
        });
      }, FLUSH_DELAY_MS);
      return;
    }
    const before = file.content.size;
    file.content = to(file.content);
    wrote(file);
    if (before < IN_MEMORY_BYTES && file.content.size >= IN_MEMORY_BYTES) await flushOne(file);
  }

  function wrote(p: Pending): void {
    p.mtimeNs = BigInt(now()) * NS_PER_MS;
    touched(p.path);
    flushIn(p, FLUSH_DELAY_MS);
  }

  function flushIn(p: Pending, ms: number): void {
    if (p.timer) clearTimeout(p.timer);
    p.timer = setTimeout(() => {
      p.timer = null;
      // (It told of what went wrong.)
      void flushOne(p).catch(() => {});
    }, ms);
  }

  async function save(p: Pending): Promise<void> {
    const mtime = String(p.mtimeNs);
    const patch = {
      ...(await contentPatch(p.entry, p.content)),
      macTimes: { atime: mtime, mtime, setAt: now() },
    };
    if (!p.isUnsaved) {
      await files.patchById(p.id, patch);
      return;
    }
    // A late try never goes over what another program has saved meanwhile.
    const base = {
      modifiedAt: num(p.entry.modifiedAt) ?? undefined,
      size: num(p.entry.size) ?? undefined,
    };
    try {
      await files.patchById(p.id, patch, { base });
    } catch (error) {
      // (Its bytes may be there from the first try, which failed after them.)
      if (!isChanged(error) || !(await sameBytes(await files.readBlob(p.path), p.content)))
        throw error;
    }
  }

  // Puts a file's written bytes into YoreFS: one patch for the whole burst. When
  // that fails they stay here and are tried again, unless the file is gone.
  function flushOne(p: Pending): Promise<void> {
    if (p.timer) {
      clearTimeout(p.timer);
      p.timer = null;
    }
    p.flushing ??= (async () => {
      try {
        await save(p);
        touched(p.path);
        pending.delete(p.path);
        toldUnsaved.delete(p.id);
      } catch (error) {
        console.warn(`[champagne] could not save ${p.path}:`, error);
        const isGone = (await files.pathFor(p.id).catch(() => p.path)) === null;
        if (isGone) pending.delete(p.path);
        else if (pending.get(p.path) === p) {
          p.isUnsaved = true;
          flushIn(p, options.retryMs ?? RETRY_MS);
        }
        const told = toldUnsaved.get(p.id);
        if (!told || (isChanged(error) && !told.isChanged)) {
          toldUnsaved.set(p.id, { isChanged: isChanged(error) });
          options.onUnsaved?.(p.path, error);
        }
        throw error;
      } finally {
        p.flushing = null;
      }
    })();
    return p.flushing;
  }

  /** Puts any bytes written under `prefix` (a file or folder) into YoreFS: all
   *  that can be, then it fails with what went wrong first. */
  async function settle(...prefixes: string[]): Promise<void> {
    const due = [...pending.values()].filter((p) =>
      prefixes.some((prefix) => within(p.path, trim(prefix))),
    );
    await closeThose(...prefixes);
    const failed = await settleAll(due);
    if (failed) throw failed.error;
  }

  async function settleAll(due: readonly Pending[]): Promise<{ error: unknown } | null> {
    let failed: { error: unknown } | null = null;
    for (const p of due)
      try {
        await flushOne(p);
      } catch (error) {
        failed ??= { error };
      }
    return failed;
  }

  // The fields that carry one file's contents and attributes onto another
  // record: its bytes, its forks (the attributes), its Mac fields and times.
  async function carried(from: Entry, fromPath: string, onto: Entry, ontoPath: string) {
    return {
      ...(await contentPatch(onto, await files.readBlob(fromPath))),
      forks: recordForks(from),
      macType: from.macType,
      macCreator: from.macCreator,
      finderFlags: from.finderFlags,
      macTimes: timesFrom(from),
      hidden: dotted(ontoPath),
    };
  }

  async function withIds<T>(work: (map: IdMap) => Promise<T>): Promise<T> {
    return work(await idMap());
  }

  const impl = {
    info: () => Promise.resolve({ name, readOnly: false }),

    stat: (raw: string) =>
      withIds(async (map) => {
        const { path, e } = await entryAt(raw);
        return statOf(pending.get(path)?.entry ?? e, path, map);
      }),

    list: (raw: string) =>
      withIds(async (map) => {
        const { path, e: dir } = await entryAt(raw);
        if (!isDir(dir)) throw fault(errno.ENOTDIR, "not a folder", path);
        const out: VolumeEntry[] = [];
        for (const e of await files.list(path, { hidden: true })) {
          const entryName = str(e.name);
          if (!entryName) continue;
          // Yore's own hidden entries stay hidden; the Mac's dot files show.
          if (e.hidden === true && !entryName.startsWith(".")) continue;
          out.push({ name: entryName, ...(await statOf(e, join(path, entryName), map)) });
        }
        return out;
      }),

    open: async (raw: string, write: boolean) => {
      const { path, e } = await entryAt(raw);
      if (write && isDir(e)) throw fault(errno.EISDIR, "a folder", path);
      if (write) writable(path);
    },

    read: async (raw: string, offset: number, length: number) => {
      const writing = pending.get(trim(raw));
      if (writing)
        return new Uint8Array(await writing.content.slice(offset, offset + length).arrayBuffer());
      const { path, e } = await entryAt(raw);
      if (isDir(e)) throw fault(errno.EISDIR, "a folder", path);
      const blob = await files.readBlob(path);
      return new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());
    },

    write: async (raw: string, offset: number, data: Uint8Array) => {
      const bytes = data.slice(); // the guest's memory is used again
      await change(
        raw,
        (content) => splice(content, offset, bytes),
        (writer) => writer.writeAt(offset, bytes),
      );
      return data.length;
    },

    truncate: (raw: string, size: number) =>
      change(
        raw,
        (content) => resize(content, size),
        (writer) => resizeInPlace(writer, size),
      ),

    // The guest's fsync: it hears "done" once the bytes are on the disk itself,
    // or why they are not. (A file saved whole is there when it is saved.)
    sync: async (raw: string) => {
      const { path, e } = await entryAt(raw);
      const writing = pending.get(path);
      if (writing) await flushOne(writing);
      const id = str(e.id);
      if (!id || !unsynced.delete(id)) return;
      try {
        const open = inPlace.get(path);
        if (open) {
          await open.writer.sync();
          return;
        }
        const writer = await files.openWrite(path, { append: true });
        try {
          await writer.sync();
        } finally {
          await writer.close();
        }
      } catch (error) {
        unsynced.add(id);
        throw error;
      }
    },

    setTimes: async (raw: string, atimeNs: bigint, mtimeNs: bigint) => {
      await settle(raw);
      const { path, e } = await entryAt(raw);
      writable(path);
      await files.patchById(idOf(e, path), {
        macTimes: { atime: String(atimeNs), mtime: String(mtimeNs), setAt: now() },
      });
      touched(path);
    },

    create: async (raw: string) => {
      const path = await newEntry(raw);
      const text = TEXT_NAME.test(path);
      await files.write(path, {
        ...(text ? { type: "txt", body: "" } : { type: "file", blob: new Blob([]), size: 0 }),
        creator: "champagne",
        ...(dotted(path) ? { hidden: true } : {}),
      });
      touched(path, parentOf(path));
    },

    mkdir: async (raw: string) => {
      const path = await newEntry(raw);
      const made = await files.mkdir(path);
      const id = str(made.id);
      if (dotted(path) && id) await files.patchById(id, { hidden: true });
      touched(path, parentOf(path));
    },

    remove: (raw: string) =>
      withIds(async (map) => {
        const { path, e } = await entryAt(raw);
        if (path === "/" || isDir(e)) throw fault(errno.EPERM, "a folder", path);
        writable(path);
        const writing = pending.get(path);
        if (writing?.timer) clearTimeout(writing.timer);
        pending.delete(path);
        // It may be the old form of a file that is being written. (One that the
        // user knows is not saved stops nobody from making room for it.)
        await closeThose("/");
        const failed = await settleAll([...pending.values()].filter((p) => !p.isUnsaved));
        if (failed) throw failed.error;
        await files.remove(path);
        // In the Trash, or under its old name again, it keeps its number.
        const id = str(e.id);
        if (id) unsynced.delete(id);
        if (!id || (await files.pathFor(id)) === null) map.forget(keyFor(e, path));
        touched(path, parentOf(path));
      }),

    rmdir: (raw: string) =>
      withIds(async (map) => {
        const { path, e } = await entryAt(raw);
        if (path === "/") throw fault(errno.EPERM, "the disk", path);
        if (!isDir(e)) throw fault(errno.ENOTDIR, "not a folder", path);
        writable(path);
        if ((await files.list(path, { hidden: true })).length)
          throw fault(errno.ENOTEMPTY, "not empty", path);
        await files.remove(path);
        map.forget(keyFor(e, path));
        touched(path, parentOf(path));
      }),

    rename: (rawFrom: string, rawTo: string) =>
      withIds(async (map) => {
        await settle(rawFrom, rawTo);
        const { path: from, e: src } = await entryAt(rawFrom);
        if (from === "/") throw fault(errno.EPERM, "the disk", from);
        writable(from);
        const found = await find(rawTo);
        const to =
          found?.path ??
          join((await entryAt(parentOf(trim(rawTo)))).path, nameOf(trim(rawTo)).normalize("NFC"));
        writable(to);
        const dst = found?.e ?? null;
        const srcId = str(src.id);
        const reHide = async (path: string) => {
          const e = await files.stat(path);
          const id = str(e?.id);
          if (id && (e?.hidden === true) !== dotted(path))
            await files.patchById(id, { hidden: dotted(path) });
        };
        // A new file that gets a text file's name is text from then on, as one made
        // under that name is: many programs save by writing another file first. Only a
        // record that holds its bytes itself has a kind to change; on a real disk the
        // name says it.
        const asText = async (): Promise<boolean> => {
          if (!TEXT_NAME.test(to) || TEXT_NAME.test(from)) return false;
          const e = await files.stat(to);
          const id = str(e?.id);
          if (!e || !id || !(e.blob instanceof Blob || Array.isArray(e.blobs))) return false;
          if ((await sizeOf(e, to)) > TEXT_MAX) return false;
          const text = bodyOf(new Uint8Array(await (await files.readBlob(to)).arrayBuffer()));
          if (text === null) return false;
          await files.patchById(id, { type: "txt", body: text, hidden: dotted(to) });
          return true;
        };
        // The file has its new name by now, so what fails here is not the rename.
        const nameIt = async () => {
          const done = await asText().catch((error: unknown) => {
            console.warn(`[champagne] ${to} stays bytes:`, error);
            return false;
          });
          if (!done) await reHide(to);
        };
        if (dst && srcId !== null && str(dst.id) === srcId) {
          await files.move(from, to); // the same file, its name in another case or form
          await reHide(to);
        } else if (!dst) {
          const parent = await files.stat(parentOf(to));
          if (!parent || !isDir(parent)) throw fault(errno.ENOENT, "no such folder", parentOf(to));
          await files.move(from, to);
          await nameIt();
        } else if (isDir(dst)) {
          if (!isDir(src)) throw fault(errno.EISDIR, "a folder", to);
          if ((await files.list(to, { hidden: true })).length)
            throw fault(errno.ENOTEMPTY, "not empty", to);
          await files.remove(to);
          map.forget(keyFor(dst, to));
          await files.move(from, to);
          await reHide(to);
        } else {
          if (isDir(src)) throw fault(errno.ENOTDIR, "not a folder", to);
          // Over a file: the file at `to` takes the copy's contents and keeps its id.
          await files.patchById(idOf(dst, to), await carried(src, from, dst, to));
          await files.remove(from);
          map.forget(keyFor(src, from));
        }
        touched(from, to, parentOf(from), parentOf(to));
      }),

    exchange: async (rawA: string, rawB: string) => {
      await settle(rawA, rawB);
      const { path: a, e: ea } = await entryAt(rawA);
      const { path: b, e: eb } = await entryAt(rawB);
      writable(a);
      writable(b);
      if (isDir(ea) || isDir(eb)) throw fault(errno.EINVAL, "a folder", isDir(ea) ? a : b);
      const intoA = await carried(eb, b, ea, a);
      const intoB = await carried(ea, a, eb, b);
      const undoA = await carried(ea, a, ea, a); // a as it is, to put back
      await files.patchById(idOf(ea, a), intoA);
      try {
        await files.patchById(idOf(eb, b), intoB);
      } catch (error) {
        await files.patchById(idOf(ea, a), undoA);
        throw error;
      }
      touched(a, b);
    },

    getxattr: async (raw: string, attr: string) => {
      await settle(raw).catch(() => {}); // (reading works all the same)
      const { path, e } = await entryAt(raw);
      const fork = recordForks(e)[xattrFork(attr)];
      if (attr === FINDER_INFO_XATTR && !isDir(e)) {
        const info = await finderInfoOf(e);
        if (!info) throw fault(errno.ENOATTR, attr, path);
        return info;
      }
      if (!fork) throw fault(errno.ENOATTR, attr, path);
      return new Uint8Array(await fork.arrayBuffer());
    },

    setxattr: async (raw: string, attr: string, data: Uint8Array) => {
      await settle(raw);
      const { path, e } = await entryAt(raw);
      writable(path);
      const forks = { ...recordForks(e), [xattrFork(attr)]: new Blob([data.slice()]) };
      // A file's FinderInfo sets its type and creator; a folder's is a FolderInfo.
      const fields = attr === FINDER_INFO_XATTR && !isDir(e) ? finderInfoFields(data) : {};
      await files.patchById(idOf(e, path), { forks, ...fields });
      touched(path);
    },

    listxattr: async (raw: string) => {
      await settle(raw).catch(() => {}); // (reading works all the same)
      const { e } = await entryAt(raw);
      return isDir(e)
        ? Object.keys(recordForks(e)).flatMap((fork) =>
            fork.startsWith("xattr:") ? [fork.slice(6)] : [],
          )
        : xattrNames(e);
    },

    removexattr: async (raw: string, attr: string) => {
      await settle(raw);
      const { path, e } = await entryAt(raw);
      writable(path);
      const fork = xattrFork(attr);
      const all = recordForks(e);
      const fileInfo = attr === FINDER_INFO_XATTR && !isDir(e);
      const had = fork in all || (fileInfo && xattrNames(e).includes(attr));
      if (!had) throw fault(errno.ENOATTR, attr, path);
      const forks = Object.fromEntries(Object.entries(all).filter(([n]) => n !== fork));
      await files.patchById(
        idOf(e, path),
        fileInfo
          ? { forks, macType: undefined, macCreator: undefined, finderFlags: undefined }
          : { forks },
      );
      touched(path);
    },

    pathOf: (id: bigint | number) =>
      withIds(async (map) => {
        const key = map.keyOf(Number(id));
        const path = !key
          ? null
          : key.startsWith("p:")
            ? key.slice(2)
            : await files.pathFor(key.slice(2));
        if (!path) throw new VolumeFault(errno.ENOENT, `no file with id ${String(id)}`);
        return path;
      }),
  };

  async function call<T>(op: string, path: string, work: () => Promise<T>): Promise<T> {
    const started = trace ? performance.now() : 0;
    try {
      return await work();
    } catch (error) {
      if (error instanceof VolumeFault) throw error;
      const code = errnoOf(error);
      if (code === errno.EIO) console.warn(`[champagne] volume ${op} ${path}:`, error);
      throw new VolumeFault(code, error instanceof Error ? error.message : String(error));
    } finally {
      trace?.(op, path, performance.now() - started);
    }
  }

  return {
    info: impl.info,
    stat: (p: string) => call("stat", p, () => impl.stat(p)),
    list: (p: string) => call("list", p, () => impl.list(p)),
    open: (p: string, write: boolean) => call("open", p, () => impl.open(p, write)),
    read: (p: string, offset: number, length: number) =>
      call("read", p, () => impl.read(p, offset, length)),
    write: (p: string, offset: number, data: Uint8Array) =>
      call("write", p, () => impl.write(p, offset, data)),
    truncate: (p: string, size: number) => call("truncate", p, () => impl.truncate(p, size)),
    sync: (p: string) => call("sync", p, () => impl.sync(p)),
    setTimes: (p: string, atimeNs: bigint, mtimeNs: bigint) =>
      call("setTimes", p, () => impl.setTimes(p, atimeNs, mtimeNs)),
    create: (p: string) => call("create", p, () => impl.create(p)),
    mkdir: (p: string) => call("mkdir", p, () => impl.mkdir(p)),
    remove: (p: string) => call("remove", p, () => impl.remove(p)),
    rmdir: (p: string) => call("rmdir", p, () => impl.rmdir(p)),
    rename: (from: string, to: string) => call("rename", from, () => impl.rename(from, to)),
    exchange: (a: string, b: string) => call("exchange", a, () => impl.exchange(a, b)),
    getxattr: (p: string, attr: string) => call("getxattr", p, () => impl.getxattr(p, attr)),
    setxattr: (p: string, attr: string, data: Uint8Array) =>
      call("setxattr", p, () => impl.setxattr(p, attr, data)),
    listxattr: (p: string) => call("listxattr", p, () => impl.listxattr(p)),
    removexattr: (p: string, attr: string) =>
      call("removexattr", p, () => impl.removexattr(p, attr)),
    pathOf: (id: bigint | number) => call("pathOf", String(id), () => impl.pathOf(id)),

    /** Whether the volume itself changed `path` just now (so a watcher need not tell the guest). */
    changedByGuest(path: string): boolean {
      const at = own.get(path);
      if (at === undefined) return false;
      if (now() - at <= OWN_CHANGE_MS) return true;
      own.delete(path);
      return false;
    },

    /** Puts every write in progress into YoreFS and saves the id map. */
    async flush(): Promise<void> {
      try {
        await settle("/");
      } finally {
        await ids.flush();
      }
    },

    /** The files whose last save went wrong. */
    unsaved(): string[] {
      return [...pending.values()].filter((p) => p.isUnsaved).map((p) => p.path);
    },

    /** Gives up what is not saved: nothing is tried again. */
    dropUnsaved(): void {
      for (const p of pending.values()) if (p.timer) clearTimeout(p.timer);
      pending.clear();
    },
  };
}

/** The volume createYoreVolume makes. */
export type YoreVolume = ReturnType<typeof createYoreVolume>;
