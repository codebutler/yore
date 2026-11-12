// The AFP server's volumes, served from the VFS: the page-side half of the
// engine's volume interface. The station worker forwards each volume call
// record (ops 0x40–0x4D, the source repo's Embed/README.md) here; this answers
// with a reply record. Pure over an injected VFS (`VolumeVfs`), so it loads
// headless and the tests run it over an in-memory double.
//
// One AFP volume per shared folder (sdk/system/sharing.ts). What a Mac may do
// with one follows the rule YoreNet neighbors already have
// (neighbors/internal/host.ts): a DROP BOX — it reads everything in the
// folder and may put NEW files directly inside it (no subfolders, no
// overwriting, no deleting or renaming what was there). A file the Mac drops
// stays the Mac's to finish — its forks written, its Finder info set,
// renamed or deleted (a cancelled copy cleans up) — until the server stops.
// A folder the VFS will not write at all is a read-only volume, and the
// engine refuses writes to those before asking.
//
// Everything a volume call carries comes from a guest on the LAN and is
// untrusted: names go through one mapper that refuses anything that is not a
// plain name inside the folder (`childPath`), existence is asked of the VFS
// right before a create or rename (never of a listing cache), and sizes,
// offsets and counts are bounded before anything is allocated
// (`MAX_FORK_BYTES`, `MAX_BUFFERED_BYTES`, `MAX_OPEN_FORKS`).
//
// Mapping:
// - Names: ./names.ts (MacRoman, 31 bytes, ':'⇄'/', deterministic mangle).
//   A Mac name is found by mapping the folder's entries and comparing, so a
//   mangled name resolves without being inverted.
// - Node IDs: per server run, per volume: the VFS record id (stable across
//   renames) → a 32-bit id from 16 up; 2 is the volume root, its parent 1.
// - Dates: the record's modifiedAt (and createdAt when it has one) as AFP
//   time, seconds from 2000-01-01 UTC.
// - Mac metadata: the record fields the rest of the desktop already uses
//   for classic Mac files (sdk/system/files/internal/plugins/classic-mac):
//   `macType`, `macCreator`, `finderFlags` and `forks.rsrc`. A file without
//   them gets a type and creator from its extension (./types.ts). The
//   Finder's flags — Invisible included — are only `finderFlags`: they
//   round-trip to Macs and never touch the VFS's own `hidden`. So the
//   "Desktop" file a Finder makes on a volume without a desktop database is
//   invisible on the Mac and an ordinary file in Filer; a Mac can neither hide
//   a file from Yore nor reveal one Yore hides (hidden records are never
//   listed to it).
// - Calls are answered ONE AT A TIME, in arrival order (`#queue`): the caps
//   below are checked and reserved with nothing else in flight, and create,
//   rename and write cannot interleave. Each call is bounded by
//   CALL_TIMEOUT_MS, so a stuck VFS call fails that one AFP request instead
//   of stalling the queue behind it (the engine's ASP tickles run on their
//   own timers and do not wait for volume replies).
// - Data: a fork opened for reading reads its Blob once and slices it per
//   read; a fork opened for writing buffers in memory and commits at close
//   (one VFS write, in one file session), so a copy is one version, not one
//   per 4 KB packet. (`files.openWrite` was the other choice: it persists
//   every append as its own write, keeps no history, cannot write at an
//   offset, and a resource fork is a record field it does not reach.)

import type { FileEntry, FileRecord } from "../../files.ts";
import {
  AFP,
  OP,
  RecordReader,
  RecordWriter,
  encodeRecord,
  opName,
  type AtRecord,
} from "./records.ts";
import {
  fromMacName,
  isValidMacName,
  macNamesFor,
  MAC_VOLUME_MAX,
  sameMacName,
  toMacName,
} from "./names.ts";
import { typeCreatorFor } from "./types.ts";

/** The slice of sdk/system/files.ts the volumes use. */
export interface VolumeVfs {
  list(path: string): Promise<FileEntry[]>;
  stat(path: string): Promise<FileEntry | null>;
  readBlob(path: string): Promise<Blob>;
  readFork(path: string, name: string): Promise<Blob | null>;
  write(path: string, record: FileRecord, opts?: { session?: string }): Promise<FileEntry>;
  patch(path: string, fields: FileRecord, opts?: { session?: string }): Promise<FileEntry>;
  rename(from: string, to: string): Promise<FileEntry>;
  remove(path: string): Promise<unknown>;
  isWritablePath(path: string): boolean;
  beginSession(path: string): Promise<{ readonly id: string; end(): Promise<void> }>;
  /** Free and total bytes for new files, when the host knows. */
  capacity?(): Promise<{ free: number; total: number }>;
  /** Why `bytes` more would not fit, or null (files.storageQuotaShortfall). */
  quotaShortfall?(bytes: number): Promise<string | null>;
}

/** One shared folder, as the server offers it. */
export interface VolumeSpec {
  readonly volumeID: number;
  /** The Mac name ("Shared"). */
  readonly name: string;
  /** The folder's VFS path ("/Home/Shared"). */
  readonly path: string;
  readonly readOnly: boolean;
}

/** The largest fork (data or resource) a Mac may write. */
export const MAX_FORK_BYTES = 64 * 1024 * 1024;
/** All write buffers of a server run together. */
export const MAX_BUFFERED_BYTES = 128 * 1024 * 1024;
/** Forks open at once, reading and writing, across every session. */
export const MAX_OPEN_FORKS = 64;
/** The creator stamped on what a Mac makes (it marks what the Mac owns). */
const MAC_MADE = "appletalk";
/** The longest one volume call may take before it is answered miscErr. */
export const CALL_TIMEOUT_MS = 20_000;

/** AFP time: seconds from 2000-01-01T00:00:00Z, as an unsigned 32-bit value. */
export function afpTime(ms: number | undefined): number {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return 0;
  return (Math.floor(ms / 1000) - 946_684_800) >>> 0;
}

/**
 * The volumes for a list of shared folders: Mac names (mangled to 27 bytes,
 * duplicates numbered), ids from 1, read-only where the VFS refuses writes.
 * `folders` are what sharing stores: /Home-relative ("/Shared").
 */
export function volumeSpecs(
  folders: readonly string[],
  isWritablePath: (path: string) => boolean,
): VolumeSpec[] {
  const paths = folders.map((f) => (f === "/" ? "/Home" : "/Home" + f));
  const names = macNamesFor(
    paths.map((p) => p.slice(p.lastIndexOf("/") + 1) || "Home"),
    MAC_VOLUME_MAX,
  );
  return paths.map((path, i) => ({
    volumeID: i + 1,
    name: names[i]!,
    path,
    readOnly: !isWritablePath(path + "/x"),
  }));
}

class AfpError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}
const fail = (code: number, message: string): never => {
  throw new AfpError(code, message);
};

/** A VFS error's code ("ENOENT: …") as an AFP result. */
function afpCodeOf(error: unknown): number {
  if (error instanceof AfpError) return error.code;
  // A malformed or out-of-range field from the wire (RecordReader).
  if (error instanceof RangeError) return AFP.paramErr;
  const text = error instanceof Error ? error.message : String(error);
  const code =
    error && typeof error === "object" && "code" in error && typeof error.code === "string"
      ? error.code
      : (/^([A-Z]{4,})\b/.exec(text)?.[1] ?? "");
  switch (code) {
    case "ENOENT":
      return AFP.objectNotFound;
    case "EEXIST":
      return AFP.objectExists;
    case "EROFS":
    case "EACCES":
    case "EPERM":
      return AFP.accessDenied;
    case "ENOTEMPTY":
      return AFP.dirNotEmpty;
    case "ENOSPC":
    case "EQUOTA":
      return AFP.diskFull;
    default:
      return AFP.miscErr;
  }
}

/**
 * The VFS path for a name a Mac gave a new item in `parent`, or a thrown
 * paramErr. The one place a Mac name becomes a path: it must be a valid Mac
 * name (≤ 31 characters, no ':' or control characters, not "." or ".."),
 * its Yore form must be a single plain segment (no '/', not empty, "." or
 * ".."), and it may not start with '.', which the VFS and its plugins use
 * for their own files (sidecars such as `.rsrc`/`.finf`, dotfiles).
 */
export function childPath(parent: string, macName: string): string {
  if (!isValidMacName(macName)) return fail(AFP.paramErr, `bad name ${JSON.stringify(macName)}`);
  const name = fromMacName(macName);
  if (!name || name === "." || name === ".." || name.includes("/") || name.includes("\0"))
    return fail(AFP.paramErr, `bad name ${JSON.stringify(macName)}`);
  if (name.startsWith("."))
    return fail(
      AFP.accessDenied,
      `names starting with "." are reserved (${JSON.stringify(macName)})`,
    );
  return `${parent}/${name}`;
}

/** A 64-bit size or offset from the wire, bounded by `max`. */
function bounded(value: number, max: number, what: string): number {
  if (!Number.isSafeInteger(value) || value < 0)
    return fail(AFP.paramErr, `${what} ${value} is not a valid size`);
  if (value > max) return fail(AFP.diskFull, `${what} ${value} is over the ${max}-byte limit`);
  return value;
}

const UP = Symbol("up");
type Component = string | typeof UP;

/**
 * An engine pathname as components. AFP pathnames separate names with NUL
 * and climb with an extra NUL ("a\0\0b": a, up, b); a pathname with no NUL
 * is one name (a Mac name may contain '/').
 */
export function pathComponents(path: string): Component[] {
  if (!path) return [];
  if (!path.includes("\0")) return [path];
  const parts = path.split("\0");
  const out: Component[] = [];
  // A leading NUL is just a separator; each later empty part climbs.
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (part) out.push(part);
    else if (i > 0 && i < parts.length - 1) out.push(UP);
  }
  return out;
}

interface Node {
  readonly cnid: number;
  readonly parent: number;
  path: string;
  readonly dir: boolean;
}

interface Child {
  node: Node;
  entry: FileEntry;
  macName: string;
}

interface Fork {
  readonly volume: Volume;
  readonly node: Node;
  readonly rsrc: boolean;
  readonly write: boolean;
  /** Reading: the fork as it was opened. */
  blob: Blob | null;
  /** Writing: the whole fork, as the Mac has written it so far. */
  buffer: Uint8Array | null;
  dirty: boolean;
}

const FOLDER_TYPES = new Set(["folder"]);
const LISTING_TTL_MS = 2000;
const FIRST_CNID = 16;
/** Finder flags: placed by the Finder (we keep no location); invisible. */
const HAS_BEEN_INITED = 0x0100;
/** volumeSetInfo bitmap bits (AFP's file and directory bitmaps agree). */
const SET_FINDER_INFO = 1 << 5;

class Volume {
  readonly spec: VolumeSpec;
  readonly #nodes = new Map<number, Node>();
  readonly #byKey = new Map<string, number>();
  #next = FIRST_CNID;
  readonly #listings = new Map<number, { at: number; children: Child[] }>();
  /** Files the Mac created during this run: still its own to finish. */
  readonly dropped = new Set<number>();
  readonly root: Node;

  constructor(spec: VolumeSpec) {
    this.spec = spec;
    this.root = { cnid: 2, parent: 1, path: spec.path, dir: true };
    this.#nodes.set(2, this.root);
  }

  node(cnid: number): Node | undefined {
    return this.#nodes.get(cnid);
  }

  nodeFor(entry: FileEntry, parent: Node): Node {
    const path = `${parent.path}/${entry.name ?? ""}`;
    const key = typeof entry.id === "string" ? `id:${entry.id}` : `path:${path}`;
    const known = this.#byKey.get(key);
    if (known !== undefined) {
      const node = this.#nodes.get(known)!;
      node.path = path;
      return node;
    }
    const node: Node = {
      cnid: this.#next++,
      parent: parent.cnid,
      path,
      dir: FOLDER_TYPES.has(String(entry.type)),
    };
    this.#nodes.set(node.cnid, node);
    this.#byKey.set(key, node.cnid);
    return node;
  }

  invalidate(dir: number): void {
    this.#listings.delete(dir);
  }

  cachedListing(dir: number, now: number): Child[] | null {
    const hit = this.#listings.get(dir);
    return hit && now - hit.at < LISTING_TTL_MS ? hit.children : null;
  }

  storeListing(dir: number, now: number, children: Child[]): void {
    this.#listings.set(dir, { at: now, children });
  }
}

export interface VolumeHostOptions {
  vfs: VolumeVfs;
  volumes: readonly VolumeSpec[];
  /** One line per call: op, path, status, bytes. */
  log?: (line: string) => void;
  now?: () => number;
  /** Tests only: smaller limits than MAX_FORK_BYTES, MAX_BUFFERED_BYTES, MAX_OPEN_FORKS. */
  limits?: Partial<Limits>;
  /** Tests only: a shorter CALL_TIMEOUT_MS. */
  callTimeoutMs?: number;
}

interface Limits {
  readonly fork: number;
  readonly buffered: number;
  readonly forks: number;
}

/** Serves volume calls for one server run. */
export class VolumeHost {
  readonly #vfs: VolumeVfs;
  readonly #volumes = new Map<number, Volume>();
  readonly #forks = new Map<number, Fork>();
  readonly #sessions = new Map<string, Promise<{ readonly id: string; end(): Promise<void> }>>();
  #nextFork = 1;
  readonly #log: (line: string) => void;
  readonly #now: () => number;
  readonly #limits: Limits;
  readonly #callTimeout: number;
  #queue: Promise<void> = Promise.resolve();

  constructor(options: VolumeHostOptions) {
    this.#limits = {
      fork: MAX_FORK_BYTES,
      buffered: MAX_BUFFERED_BYTES,
      forks: MAX_OPEN_FORKS,
      ...options.limits,
    };
    this.#callTimeout = options.callTimeoutMs ?? CALL_TIMEOUT_MS;
    this.#vfs = options.vfs;
    for (const spec of options.volumes) this.#volumes.set(spec.volumeID, new Volume(spec));
    this.#log = options.log ?? (() => {});
    this.#now = options.now ?? (() => Date.now());
  }

  /** The serverStart payload's volume list. */
  static encodeVolumes(writer: RecordWriter, volumes: readonly VolumeSpec[]): RecordWriter {
    writer.u16(volumes.length);
    for (const v of volumes)
      writer
        .u16(v.volumeID)
        .u8(v.readOnly ? 1 : 0)
        .str(v.name);
    return writer;
  }

  /** Bytes held by open write forks (what the buffer budget bounds). */
  get bufferedBytes(): number {
    let total = 0;
    for (const fork of this.#forks.values()) total += fork.buffer?.buffer.byteLength ?? 0;
    return total;
  }

  /** Forks open now. */
  get openForks(): number {
    return this.#forks.size;
  }

  /** Answers one volume call with its reply record. Never throws. */
  async handle(call: AtRecord): Promise<Uint8Array> {
    const answer = this.#queue.then(() => this.#bounded(call));
    this.#queue = answer.then(
      () => undefined,
      () => undefined,
    );
    return answer;
  }

  /** One call, or miscErr once it has taken CALL_TIMEOUT_MS. */
  #bounded(call: AtRecord): Promise<Uint8Array> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<Uint8Array>((resolve) => {
      timer = setTimeout(() => {
        this.#log(`${opName(call.op)} timed out after ${this.#callTimeout} ms`);
        resolve(
          encodeRecord({
            id: call.id,
            op: call.op,
            status: AFP.miscErr,
            payload: new TextEncoder().encode("the volume did not answer in time"),
          }),
        );
      }, this.#callTimeout);
    });
    return Promise.race([this.#run(call), timeout]).finally(() => clearTimeout(timer));
  }

  async #run(call: AtRecord): Promise<Uint8Array> {
    const started = this.#now();
    let status = 0;
    let payload: Uint8Array = new Uint8Array(0);
    let what = "";
    try {
      const r = new RecordReader(call.payload);
      const out = new RecordWriter();
      what = await this.#dispatch(call.op, r, out);
      payload = out.done();
    } catch (error) {
      status = afpCodeOf(error);
      const message = error instanceof Error ? error.message : String(error);
      what ||= message;
      payload = new TextEncoder().encode(message);
    }
    this.#log(
      `${opName(call.op)} ${what} → ${status}${payload.length ? ` ${payload.length} B` : ""} (${this.#now() - started} ms)`,
    );
    return encodeRecord({ id: call.id, op: call.op, status, payload });
  }

  /** Commits open writes, releases every buffer and ends the file sessions (server stop). */
  async close(): Promise<void> {
    const open = Array.from(this.#forks.values());
    this.#forks.clear();
    for (const fork of open) {
      await this.#commit(fork).catch(() => {});
      fork.buffer = null;
      fork.blob = null;
    }
    const sessions = [...this.#sessions.values()];
    this.#sessions.clear();
    await Promise.allSettled(sessions.map(async (s) => (await s).end()));
  }

  #volume(id: number): Volume {
    return this.#volumes.get(id) ?? fail(AFP.paramErr, `no volume ${id}`);
  }

  async #dispatch(op: number, r: RecordReader, out: RecordWriter): Promise<string> {
    if (op >= OP.forkRead && op <= OP.forkClose) return this.#forkOp(op, r, out);
    const volume = this.#volume(r.u16());
    switch (op) {
      case OP.volumeInfo: {
        const cap = (await this.#vfs.capacity?.()) ?? { free: 1 << 30, total: 2 ** 31 - 1 };
        const root = await this.#vfs.stat(volume.spec.path);
        const clamp = (n: number) => Math.max(0, Math.min(n, 0x7fffffff));
        // Free space is what one copy may use, so the Finder refuses an
        // oversized copy before it starts rather than failing midway.
        const free = Math.min(
          cap.free,
          this.#limits.fork,
          this.#limits.buffered - this.bufferedBytes,
        );
        out
          .u16(0)
          .u32(afpTime(createdOf(root)))
          .u32(afpTime(root?.modifiedAt))
          .u64(volume.spec.readOnly ? 0 : clamp(free))
          .u64(clamp(cap.total))
          .u32(4096);
        return volume.spec.name;
      }
      case OP.volumeEnumerate: {
        const dir = await this.#resolve(volume, r.u32(), r.str());
        if (!dir.dir) fail(AFP.objectTypeErr, `${dir.path} is not a folder`);
        const children = await this.#children(volume, dir);
        out.u16(Math.min(children.length, 0xffff));
        for (const child of children.slice(0, 0xffff)) await this.#info(out, volume, child);
        return `${dir.path} (${children.length})`;
      }
      case OP.volumeGetInfo: {
        const dirID = r.u32();
        const path = r.str();
        const node = await this.#resolve(volume, dirID, path);
        await this.#info(out, volume, await this.#childOf(volume, node));
        return node.path;
      }
      case OP.volumeCreateFile: {
        const dir = await this.#resolve(volume, r.u32(), "");
        const name = r.str();
        return this.#createFile(volume, dir, name);
      }
      case OP.volumeCreateDirectory:
        return fail(AFP.accessDenied, `new folders are not accepted (${volume.spec.name})`);
      case OP.volumeDelete: {
        const node = await this.#resolve(volume, r.u32(), r.str());
        this.#mustOwn(volume, node, "delete");
        for (const [handle, fork] of this.#forks)
          if (fork.node === node) fail(AFP.accessDenied, `${node.path} is open (#${handle})`);
        await this.#vfs.remove(node.path);
        volume.dropped.delete(node.cnid);
        volume.invalidate(node.parent);
        return node.path;
      }
      case OP.volumeRename: {
        const node = await this.#resolve(volume, r.u32(), r.str());
        const name = r.str();
        this.#mustOwn(volume, node, "rename");
        const parent = volume.node(node.parent) ?? volume.root;
        const to = childPath(parent.path, name);
        if (to !== node.path) await this.#mustBeFree(parent, to, name, node.path);
        await this.#vfs.rename(node.path, to);
        node.path = to;
        volume.invalidate(parent.cnid);
        return `${node.path}`;
      }
      case OP.forkOpen: {
        const node = await this.#resolve(volume, r.u32(), r.str());
        const rsrc = r.u8() === 1;
        const mode = r.u16();
        if (node.dir) fail(AFP.objectTypeErr, `${node.path} is a folder`);
        if (this.#forks.size >= this.#limits.forks)
          fail(AFP.tooManyFilesOpen, `${this.#limits.forks} forks are open already`);
        const write = (mode & 0x0002) !== 0;
        if (write) this.#mustOwn(volume, node, "write");
        const fork: Fork = { volume, node, rsrc, write, blob: null, buffer: null, dirty: false };
        const blob = rsrc
          ? ((await this.#vfs.readFork(node.path, "rsrc")) ?? new Blob([]))
          : await this.#vfs.readBlob(node.path);
        if (write) {
          bounded(blob.size, this.#limits.fork, "fork");
          this.#reserve(blob.size);
          fork.buffer = new Uint8Array(await blob.arrayBuffer());
        } else fork.blob = blob;
        const handle = this.#nextFork++;
        this.#forks.set(handle, fork);
        out.u32(handle);
        return `${node.path}${rsrc ? " [rsrc]" : ""} ${write ? "rw" : "r"} #${handle}`;
      }
      case OP.volumeSetInfo:
        return this.#setInfo(volume, r);
      default:
        return fail(AFP.paramErr, `unknown volume op ${opName(op)}`);
    }
  }

  async #forkOp(op: number, r: RecordReader, out: RecordWriter): Promise<string> {
    const handle = r.u32();
    const fork = this.#forks.get(handle) ?? fail(AFP.paramErr, `no fork #${handle}`);
    const label = `#${handle}`;
    switch (op) {
      case OP.forkRead: {
        const offset = bounded(r.u64(), Number.MAX_SAFE_INTEGER, "offset");
        const length = r.u32();
        const size = fork.buffer ? fork.buffer.length : fork.blob!.size;
        const end = Math.min(size, offset + length);
        if (offset < end) {
          if (fork.buffer) out.bytes(fork.buffer.subarray(offset, end));
          else out.bytes(new Uint8Array(await fork.blob!.slice(offset, end).arrayBuffer()));
        }
        return `${label} @${offset}+${length}`;
      }
      case OP.forkWrite: {
        const offset = r.u64();
        const data = r.rest();
        if (!fork.write || !fork.buffer) return fail(AFP.accessDenied, `${label} is read-only`);
        // Bounded BEFORE anything grows: a sparse write at a huge offset
        // would otherwise allocate everything up to it.
        const end = bounded(offset + data.length, this.#limits.fork, "fork end");
        if (end > fork.buffer.length) this.#grow(fork, end);
        fork.buffer.set(data, offset);
        fork.dirty = true;
        out.u64(end);
        return `${label} @${offset}+${data.length}`;
      }
      case OP.forkGetLength: {
        out.u64(fork.buffer ? fork.buffer.length : fork.blob!.size);
        return label;
      }
      case OP.forkSetLength: {
        const length = bounded(r.u64(), this.#limits.fork, "fork length");
        if (!fork.write || !fork.buffer) return fail(AFP.accessDenied, `${label} is read-only`);
        if (length > fork.buffer.length) this.#grow(fork, length);
        else fork.buffer = fork.buffer.subarray(0, length);
        fork.dirty = true;
        return `${label} → ${length}`;
      }
      case OP.forkClose: {
        this.#forks.delete(handle);
        try {
          await this.#commit(fork);
        } finally {
          fork.buffer = null;
          fork.blob = null;
        }
        return `${label} ${fork.node.path}`;
      }
      default:
        return fail(AFP.paramErr, `unknown fork op ${opName(op)}`);
    }
  }

  /** Refuses growth past the server's buffer budget. */
  #reserve(extra: number): void {
    if (this.bufferedBytes + extra > this.#limits.buffered)
      fail(AFP.diskFull, `writes in progress already hold ${this.bufferedBytes} bytes`);
  }

  /** Grows a write buffer to `length` (bounded by the caller). */
  #grow(fork: Fork, length: number): void {
    const buffer = fork.buffer!;
    if (length <= buffer.buffer.byteLength - buffer.byteOffset) {
      fork.buffer = new Uint8Array(buffer.buffer, buffer.byteOffset, length);
      return;
    }
    // Room for the next few packets, never past the fork limit.
    const capacity = Math.min(this.#limits.fork, Math.max(length, buffer.length * 2, 64 * 1024));
    this.#reserve(capacity - buffer.buffer.byteLength);
    const grown = new Uint8Array(capacity);
    grown.set(buffer);
    fork.buffer = grown.subarray(0, length);
  }

  /** Only a file the Mac dropped in this run may be changed. */
  #mustOwn(volume: Volume, node: Node, what: string): void {
    if (volume.spec.readOnly) fail(AFP.volLocked, `${volume.spec.name} is read-only`);
    if (!volume.dropped.has(node.cnid))
      fail(AFP.accessDenied, `may not ${what} ${node.path}: Macs may only add new files`);
  }

  /**
   * Refuses a new name that anything in `dir` already has. Asked of the VFS
   * itself, now: the record at `path` (hidden or not), and every entry of a
   * fresh listing whose name is the same to a Mac (case, normalization, or
   * its mapped Mac name). `except` is the path being renamed.
   */
  async #mustBeFree(dir: Node, path: string, macName: string, except?: string): Promise<void> {
    const there = await this.#vfs.stat(path);
    if (there && path !== except) fail(AFP.objectExists, `${macName} exists`);
    const name = fromMacName(macName);
    for (const entry of await this.#vfs.list(dir.path)) {
      if (typeof entry.name !== "string" || `${dir.path}/${entry.name}` === except) continue;
      if (sameMacName(entry.name, name) || sameMacName(toMacName(entry.name), macName))
        fail(AFP.objectExists, `${macName} is taken by ${entry.name}`);
    }
  }

  async #createFile(volume: Volume, dir: Node, name: string): Promise<string> {
    if (volume.spec.readOnly) fail(AFP.volLocked, `${volume.spec.name} is read-only`);
    if (dir !== volume.root)
      fail(AFP.accessDenied, `new files go directly in ${volume.spec.name}, not in its folders`);
    const path = childPath(dir.path, name);
    await this.#mustBeFree(dir, path, name);
    const { macType, macCreator } = typeCreatorFor(path, null);
    const entry = await this.#vfs.write(path, {
      type: "file",
      creator: MAC_MADE,
      size: 0,
      macType,
      macCreator,
      finderFlags: 0,
    } as FileRecord);
    const node = volume.nodeFor({ ...entry, name: path.slice(dir.path.length + 1) }, dir);
    volume.dropped.add(node.cnid);
    volume.invalidate(dir.cnid);
    return path;
  }

  /**
   * FPSetFileParms / FPSetDirParms / FPSetFileDirParms: keeps the Finder info
   * of a file the Mac owns (type, creator, flags — kept as Finder flags only).
   * Anything else is acknowledged and nothing is kept (see below).
   */
  async #setInfo(volume: Volume, r: RecordReader): Promise<string> {
    const node = await this.#resolve(volume, r.u32(), r.str());
    const bitmap = r.u16();
    r.u16(); // attributes
    r.u32(); // created
    r.u32(); // modified
    const info = r.bytes(32);
    if (volume.spec.readOnly) fail(AFP.volLocked, `${volume.spec.name} is read-only`);
    // The Finder stamps the folder it copies into (dates, window state)
    // before it copies, and gives up with a disk error when that is
    // refused (measured on System 7.5). So anything the Mac does not own is
    // answered with success and nothing is kept: it cannot change a thing
    // that was there, and the copy goes ahead.
    if (!volume.dropped.has(node.cnid)) return `${node.path} (not the Mac's: nothing kept)`;
    if (!(bitmap & SET_FINDER_INFO) || node.dir) return `${node.path} (nothing kept)`;
    const code = (at: number) => String.fromCharCode(...info.subarray(at, at + 4));
    const flags = ((info[8]! << 8) | info[9]!) & ~HAS_BEEN_INITED;
    await this.#vfs.patch(
      node.path,
      {
        macType: code(0),
        macCreator: code(4),
        finderFlags: flags,
      } as FileRecord,
      await this.#sessionOpts(node.path),
    );
    volume.invalidate(node.parent);
    return `${node.path} ${code(0)}/${code(4)} flags 0x${flags.toString(16)}`;
  }

  async #sessionOpts(path: string): Promise<{ session: string } | undefined> {
    let session = this.#sessions.get(path);
    if (!session) {
      session = this.#vfs.beginSession(path);
      this.#sessions.set(path, session);
    }
    try {
      return { session: (await session).id };
    } catch {
      return undefined;
    }
  }

  async #commit(fork: Fork): Promise<void> {
    if (!fork.write || !fork.dirty || !fork.buffer) return;
    const bytes = fork.buffer.slice();
    const path = fork.node.path;
    const shortfall = await this.#vfs.quotaShortfall?.(bytes.length);
    if (shortfall) fail(AFP.diskFull, shortfall);
    const opts = await this.#sessionOpts(path);
    if (fork.rsrc) {
      const record = await this.#vfs.stat(path);
      const forks: Record<string, Blob> = {};
      const current = record?.forks;
      if (current && typeof current === "object")
        for (const [name, blob] of Object.entries(current))
          if (blob instanceof Blob) forks[name] = blob;
      if (bytes.length) forks.rsrc = new Blob([bytes]);
      else delete forks.rsrc;
      await this.#vfs.patch(
        path,
        { forks: Object.keys(forks).length ? forks : null } as FileRecord,
        opts,
      );
    } else {
      // A whole-record write keeps the id; carry the Mac fields across it.
      const current = await this.#vfs.stat(path);
      const record: Record<string, unknown> = {
        type: "file",
        creator: MAC_MADE,
        blob: new Blob([bytes]),
        size: bytes.length,
      };
      for (const key of ["mime", "macType", "macCreator", "finderFlags", "forks"] as const)
        if (current && current[key] !== undefined && current[key] !== null)
          record[key] = current[key];
      await this.#vfs.write(path, record as FileRecord, opts);
    }
    fork.dirty = false;
    fork.volume.invalidate(fork.node.parent);
    this.#log(`commit ${path}${fork.rsrc ? " [rsrc]" : ""} ${bytes.length} B`);
  }

  /** Resolves (dirID, pathname) to a node. Paths come only from listings,
   *  so a name can never reach outside the volume; "up" stops at its root. */
  async #resolve(volume: Volume, dirID: number, path: string): Promise<Node> {
    let comps = pathComponents(path);
    let node: Node | undefined;
    if (dirID === 1) {
      // The root's parent: the pathname starts with the volume's name.
      const first = comps[0];
      if (typeof first !== "string" || !sameMacName(first, volume.spec.name))
        return fail(AFP.objectNotFound, `nothing named ${JSON.stringify(path)} above the root`);
      node = volume.root;
      comps = comps.slice(1);
    } else {
      node = volume.node(dirID) ?? fail(AFP.objectNotFound, `no node ${dirID}`);
      // The engine's own client may name the root by the volume's name.
      if (dirID === 2 && comps.length === 1 && comps[0] === volume.spec.name) return node;
    }
    for (const comp of comps) {
      if (comp === UP) {
        node = node.cnid === 2 ? node : (volume.node(node.parent) ?? volume.root);
        continue;
      }
      const hit = await this.#child(volume, node, comp);
      if (hit) {
        node = hit;
        continue;
      }
      // The engine's own client ops write '/'-separated paths (its README);
      // a Mac sends NUL-separated ones, and its names may contain '/'. So
      // '/' separates only when no entry has the whole name.
      if (!path.includes("\0") && comp.includes("/")) {
        for (const part of comp.split("/").filter(Boolean))
          node =
            (await this.#child(volume, node, part)) ??
            fail(AFP.objectNotFound, `no ${JSON.stringify(part)} in ${node.path}`);
        continue;
      }
      return fail(AFP.objectNotFound, `no ${JSON.stringify(comp)} in ${node.path}`);
    }
    return node;
  }

  /** The child of `dir` with the Mac name `name`, exactly or ignoring case. */
  async #child(volume: Volume, dir: Node, name: string): Promise<Node | null> {
    if (!dir.dir) return fail(AFP.objectNotFound, `${dir.path} is not a folder`);
    const children = await this.#children(volume, dir);
    const hit =
      children.find((c) => c.macName === name) ??
      children.find((c) => sameMacName(c.macName, name));
    return hit?.node ?? null;
  }

  /** A folder's entries a Mac may see, with node ids and Mac names: never a
   *  hidden record (the host hides it; a Mac may not reveal it). */
  async #children(volume: Volume, dir: Node): Promise<Child[]> {
    const now = this.#now();
    const cached = volume.cachedListing(dir.cnid, now);
    if (cached) return cached;
    const entries = (await this.#vfs.list(dir.path)).filter(
      (e) => !e.hidden && typeof e.name === "string" && e.name !== "",
    );
    const macNames = macNamesFor(entries.map((e) => e.name!));
    const children = entries.map((entry, i) => ({
      node: volume.nodeFor(entry, dir),
      entry,
      macName: macNames[i]!,
    }));
    volume.storeListing(dir.cnid, now, children);
    return children;
  }

  /** The node's listing entry (or the root's own). */
  async #childOf(volume: Volume, node: Node): Promise<Child> {
    if (node.cnid === 2) {
      const entry = (await this.#vfs.stat(node.path)) ?? { name: volume.spec.name, type: "folder" };
      return { node, entry, macName: volume.spec.name };
    }
    const parent = volume.node(node.parent) ?? volume.root;
    const hit = (await this.#children(volume, parent)).find((c) => c.node === node);
    return hit ?? fail(AFP.objectNotFound, `${node.path} is gone`);
  }

  /** One file info record (see the README's volume calls). */
  async #info(out: RecordWriter, volume: Volume, child: Child): Promise<void> {
    const { node, entry } = child;
    out
      .u32(node.cnid)
      .u32(node.parent)
      .u8(node.dir ? 1 : 0)
      .u16(0);
    out.u32(afpTime(createdOf(entry))).u32(afpTime(entry.modifiedAt));
    out.bytes(node.dir ? new Uint8Array(32) : finderInfo(entry));
    if (node.dir) {
      const offspring = (await this.#children(volume, node)).length;
      out.u64(0).u64(0).u16(Math.min(offspring, 0xffff));
    } else {
      const size =
        typeof entry.size === "number" ? entry.size : (await this.#vfs.readBlob(node.path)).size;
      out.u64(size).u64(rsrcSize(entry)).u16(0);
    }
    out.str(child.macName);
  }
}

function createdOf(entry: FileEntry | null): number | undefined {
  const created = entry?.createdAt;
  return typeof created === "number" ? created : entry?.modifiedAt;
}

function rsrcSize(entry: FileEntry): number {
  const forks = entry.forks;
  if (!forks || typeof forks !== "object" || !("rsrc" in forks)) return 0;
  const rsrc = forks.rsrc;
  return rsrc instanceof Blob ? rsrc.size : 0;
}

/** 32 bytes of Finder info: FInfo (type, creator, flags) + an empty FXInfo. */
function finderInfo(entry: FileEntry): Uint8Array {
  const { macType, macCreator } = typeCreatorFor(
    String(entry.name ?? ""),
    typeof entry.macType === "string" && typeof entry.macCreator === "string"
      ? { macType: entry.macType, macCreator: entry.macCreator }
      : null,
    String(entry.type ?? ""),
  );
  const flags = (typeof entry.finderFlags === "number" ? entry.finderFlags : 0) & ~HAS_BEEN_INITED;
  const out = new Uint8Array(32);
  for (let i = 0; i < 4; i++) {
    out[i] = macType.charCodeAt(i) & 0xff;
    out[4 + i] = macCreator.charCodeAt(i) & 0xff;
  }
  out[8] = (flags >> 8) & 0xff;
  out[9] = flags & 0xff;
  return out;
}
