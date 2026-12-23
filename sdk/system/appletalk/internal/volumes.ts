import { requiredValue as checkedInvariant } from "../../../platform/required-value.ts";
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
// THE INVARIANT. Everything a volume call carries comes from a guest on the
// LAN and is untrusted, and nothing is authorized from a cache or from state
// the guest can influence. Every op that names an item resolves it through
// ONE function, `#resolve` → `#validate`, which re-derives from the VFS at
// call time that
//   (1) the record exists (by its VFS id, so a deleted-and-recreated path is
//       a different record, and a rename by the host is followed or refused),
//   (2) it is inside this volume's shared root,
//   (3) nothing between the root and it is hidden,
//   (4) the share is still live (and, for a write, writable),
// and every fork op re-validates its fork's record the same way (a fork
// whose record left the share is closed). Separately,
//   (5) sizes, offsets and counts from the wire are bounded before anything
//       is allocated (`MAX_FORK_BYTES`, `MAX_BUFFERED_BYTES`,
//       `MAX_OPEN_FORKS`; `RecordReader` refuses 64-bit values past 2^53).
// A Mac name becomes a path only through `childPath`, existence before a
// create or rename is asked of the VFS (`#mustBeFree`), and no other code
// here hands `vfs.*` a guest-derived path or id: the paths it passes are the
// validated node's, a child of a validated folder from a fresh listing, or
// `childPath`'s.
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
//   round-trip to Macs and never touch the VFS's own `hidden`: a file a Mac
//   marks invisible is invisible on the Mac and an ordinary file in Filer;
//   a Mac can neither hide a file from Yore nor reveal one Yore hides
//   (hidden records are never listed to it).
// - Desktop database: when a `DesktopDb` store is attached, serverStart sets
//   VOLUME_FLAG.hostsDesktop and dt* calls (0x50–0x57) persist Finder icons,
//   APPL bindings and Get Info comments keyed by VFS record id in the app
//   data folder (/Home/Library/appletalk/desktop-db.json) — never as a
//   "Desktop" file in the share. Without one, the engine keeps an in-memory
//   database per volume while the server runs.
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
import { DesktopDbError, type DesktopDb } from "./desktop-db.ts";
import {
  AFP,
  OP,
  RecordReader,
  RecordWriter,
  encodeRecord,
  opName,
  VOLUME_FLAG,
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

/** A fork's bytes, read as they are asked for: a Blob is one. */
export interface ForkBytes {
  readonly size: number;
  slice(from: number, to: number): { arrayBuffer(): Promise<ArrayBuffer> };
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** The slice of sdk/system/files.ts the volumes use. */
export interface VolumeVfs {
  list(path: string): Promise<FileEntry[]>;
  stat(path: string): Promise<FileEntry | null>;
  readBlob(path: string): Promise<ForkBytes>;
  readFork(path: string, name: string): Promise<ForkBytes | null>;
  write(path: string, record: FileRecord, opts?: { session?: string }): Promise<FileEntry>;
  patch(path: string, fields: FileRecord, opts?: { session?: string }): Promise<FileEntry>;
  renameById(id: string, to: { name: string }): Promise<FileEntry>;
  removeById(id: string): Promise<unknown>;
  isWritablePath(path: string): boolean;
  beginSession(path: string): Promise<{ readonly id: string; end(): Promise<void> }>;
  /** The current path of the record with `id`, or null when it is gone. */
  pathFor(id: string): Promise<string | null>;
  /** The record with `id`, or null. Commits go by id, never by path. */
  statById(id: string): Promise<FileEntry | null>;
  writeById(id: string, record: FileRecord, opts?: { session?: string }): Promise<FileEntry>;
  patchById(id: string, fields: FileRecord, opts?: { session?: string }): Promise<FileEntry>;
  /** Bytes still free for new files in the store, or null when the host
   *  cannot say. */
  freeBytes?(): Promise<number | null>;
  /** Why `bytes` more would not fit, or null (files.storageQuotaShortfall). */
  quotaShortfall?(bytes: number): Promise<string | null>;
  /** There where a folder the VFS will write is the Macs' as a disk of their own
   *  is: they change, move and delete what is in it and make folders. Without it
   *  every folder is a drop box. */
  readonly whole?: {
    mkdir(path: string): Promise<FileEntry>;
    moveById(id: string, to: string): Promise<FileEntry>;
  };
}

/** One shared folder, as the server offers it. */
export interface VolumeSpec {
  readonly volumeID: number;
  /** The Mac name ("Shared"). */
  readonly name: string;
  /** The folder's path in the filesystem (home + "/Shared"). */
  readonly path: string;
  readonly readOnly: boolean;
}

/** The largest fork (data or resource) a Mac may write. */
export const MAX_FORK_BYTES = 64 * 1024 * 1024;
/** All write buffers of a server run together. */
export const MAX_BUFFERED_BYTES = 128 * 1024 * 1024;
/** Forks open at once, reading and writing, across every session. */
export const MAX_OPEN_FORKS = 64;
/** The `creator` stamped on records a Mac makes: a provenance label only
 *  (Filer and version history show which app made a file). Nothing here
 *  reads it for an access or visibility decision; ownership is the
 *  volume's `dropped` set, decided in this run. */
const MAC_MADE = "appletalk";
/** The longest one volume call may take before it is answered miscErr. */
export const CALL_TIMEOUT_MS = 20_000;
/** serverStart option bit 0: guests may log in. */
const SERVER_OPTION_GUESTS = 0x0001;
/** ASP session timing (the engine's defaults): the server tickles every
 *  session this often and closes one it has heard nothing from for this long. */
const TICKLE_INTERVAL_MS = 30_000;
const SESSION_TIMEOUT_MS = 120_000;

/** AFP time: seconds from 2000-01-01T00:00:00Z, as an unsigned 32-bit value. */
export function afpTime(ms: number | undefined): number {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return 0;
  return (Math.floor(ms / 1000) - 946_684_800) >>> 0;
}

/**
 * The volumes for a list of shared folders: Mac names (mangled to 27 bytes,
 * duplicates numbered), ids from 1, read-only where the VFS refuses writes.
 * `folders` are what sharing stores: relative to the home folder `home`
 * ("/Shared").
 */
export function volumeSpecs(
  folders: readonly string[],
  isWritablePath: (path: string) => boolean,
  home: string,
): VolumeSpec[] {
  const paths = folders.map((f) => (f === "/" ? home : home + f));
  const names = macNamesFor(
    paths.map((p) => p.slice(p.lastIndexOf("/") + 1) || "Home"),
    MAC_VOLUME_MAX,
  );
  return paths.map((path, i) => ({
    volumeID: i + 1,
    name: checkedInvariant(names[i], "required names[i]"),
    path,
    readOnly: !isWritablePath(path + "/x"),
  }));
}

class AfpError extends Error {
  constructor(
    readonly code: number,
    message: string,
    /** Expected and reported elsewhere: no warning for this one. */
    readonly quiet = false,
  ) {
    super(message);
  }
}
const fail = (code: number, message: string): never => {
  throw new AfpError(code, message);
};

/** A VFS error's code ("ENOENT: …") as an AFP result. */
function afpCodeOf(error: unknown): number {
  if (error instanceof AfpError || error instanceof DesktopDbError) return error.code;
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
    return fail(AFP.paramErr, `${what} ${String(value)} is not a valid size`);
  if (value > max)
    return fail(AFP.diskFull, `${what} ${String(value)} is over the ${String(max)}-byte limit`);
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
    const part = checkedInvariant(parts[i], "required parts[i]");
    if (part) out.push(part);
    else if (i > 0 && i < parts.length - 1) out.push(UP);
  }
  return out;
}

interface Node {
  readonly cnid: number;
  parent: number;
  path: string;
  readonly dir: boolean;
  /** The VFS record id (null for the root and id-less records). */
  readonly vfsId: string | null;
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
  blob: ForkBytes | null;
  /** Writing: the whole fork, as the Mac has written it so far. */
  buffer: Uint8Array | null;
  dirty: boolean;
}

/** One volume call's state, shared with its timeout. */
interface CallToken {
  abandoned: boolean;
}

const FOLDER_TYPES = new Set(["folder"]);
const LISTING_TTL_MS = 2000;
/** AFP 2.x carries a volume's free and total bytes as 32-bit fields, and a
 *  System 7 Finder reads them as signed: nothing above 2 GB − 1. */
export const AFP2_MAX_BYTES = 0x7fff_ffff;
/** How long a count of a folder's bytes is reused (the Finder asks for the
 *  volume's sizes every few seconds); a commit or delete moves it by its
 *  delta. */
const USED_TTL_MS = 30_000;
/** The most entries one count walks; past it, the bytes counted so far. */
const USED_MAX_ENTRIES = 20_000;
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
  /** The bytes in the folder, as last counted (volumeInfo's "in disk"). */
  used: { at: number; bytes: number } | null = null;

  /** Moves the counted bytes by what a commit or delete changed, so the
   *  Finder sees it at once without a recount (none yet: nothing to move). */
  adjustUsed(delta: number): void {
    if (this.used) this.used = { ...this.used, bytes: Math.max(0, this.used.bytes + delta) };
  }
  readonly root: Node;

  constructor(spec: VolumeSpec) {
    this.spec = spec;
    this.root = { cnid: 2, parent: 1, path: spec.path, dir: true, vfsId: null };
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
      const node = checkedInvariant(this.#nodes.get(known), "required this.#nodes.get(known)");
      node.path = path;
      return node;
    }
    const node: Node = {
      cnid: this.#next++,
      parent: parent.cnid,
      path,
      dir: FOLDER_TYPES.has(String(entry.type)),
      vfsId: typeof entry.id === "string" ? entry.id : null,
    };
    this.#nodes.set(node.cnid, node);
    this.#byKey.set(key, node.cnid);
    return node;
  }

  /** Follows an item, and all that is in it, to its new path. */
  moved(node: Node, path: string, parent: number): void {
    const from = node.path;
    for (const each of this.#nodes.values())
      if (each.path.startsWith(`${from}/`)) each.path = path + each.path.slice(from.length);
    this.#byKey.delete(`path:${from}`);
    node.path = path;
    this.invalidate(node.parent);
    this.invalidate(parent);
    node.parent = parent;
  }

  invalidate(dir: number): void {
    this.#listings.delete(dir);
  }

  /** Drops a node that no longer names a record the Mac may use. */
  forget(node: Node): void {
    if (node.cnid === 2) return;
    this.#nodes.delete(node.cnid);
    for (const [key, cnid] of this.#byKey) if (cnid === node.cnid) this.#byKey.delete(key);
    this.dropped.delete(node.cnid);
    this.#listings.delete(node.cnid);
  }

  cachedListing(dir: number, now: number): Child[] | null {
    const hit = this.#listings.get(dir);
    return hit && now - hit.at < LISTING_TTL_MS ? hit.children : null;
  }

  /** Stores a fresh listing and drops the nodes of the folder's previous
   *  listing that are no longer in it (hidden, moved, deleted). */
  storeListing(dir: number, now: number, children: Child[]): void {
    const before = this.#listings.get(dir)?.children ?? [];
    const kept = new Set(children.map((c) => c.node));
    for (const old of before) if (!kept.has(old.node)) this.forget(old.node);
    this.#listings.set(dir, { at: now, children });
  }
}

export interface VolumeHostOptions {
  vfs: VolumeVfs;
  volumes: readonly VolumeSpec[];
  /** One line per call: op, path, status, bytes. */
  log?: (line: string) => void;
  /** Real faults, shown with debugging off: a VFS error, a call that timed
   *  out, a write that was dropped or not kept. A Mac's ordinary refusals
   *  (not found, access denied by the drop box, exists) are not faults. */
  warn?: (line: string) => void;
  now?: () => number;
  /** Tests only: smaller limits than MAX_FORK_BYTES, MAX_BUFFERED_BYTES, MAX_OPEN_FORKS. */
  limits?: Partial<Limits>;
  /** Tests only: a shorter CALL_TIMEOUT_MS. */
  callTimeoutMs?: number;
  /** Whether the folder at this VFS path is still shared (asked at every
   *  call). Absent: the volumes are fixed for the run. */
  isShared?: (path: string) => boolean;
  /** Persistent AFP Desktop database (FPOpenDT / dt* calls 0x50–0x57). Absent:
   *  the host declines dt calls and the engine keeps an in-memory database. */
  desktopDb?: DesktopDb;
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
  readonly #warn: (line: string) => void;
  readonly #now: () => number;
  readonly #limits: Limits;
  readonly #callTimeout: number;
  readonly #isShared: (path: string) => boolean;
  readonly #desktopDb: DesktopDb | null;
  #queue: Promise<void> = Promise.resolve();
  /** Set by stopping()/close(): only fork calls for forks already open are taken. */
  #closing = false;
  /** Write forks the engine closed, unfinished, as the server stopped. */
  readonly #unfinished: Fork[] = [];
  /** Calls started or finished (what "the engine is still closing" means). */
  #activity = 0;
  #inFlight = 0;

  constructor(options: VolumeHostOptions) {
    this.#limits = {
      fork: MAX_FORK_BYTES,
      buffered: MAX_BUFFERED_BYTES,
      forks: MAX_OPEN_FORKS,
      ...options.limits,
    };
    this.#callTimeout = options.callTimeoutMs ?? CALL_TIMEOUT_MS;
    this.#isShared = options.isShared ?? (() => true);
    this.#desktopDb = options.desktopDb ?? null;
    this.#vfs = options.vfs;
    for (const spec of options.volumes) this.#volumes.set(spec.volumeID, new Volume(spec));
    this.#log = options.log ?? (() => {});
    this.#warn =
      options.warn ??
      ((line) => {
        console.warn("[appletalk]", line);
      });
    this.#now = options.now ?? (() => Date.now());
  }

  /**
   * The whole serverStart record, in the shape that says everything
   * (Embed/README.md "serverStart"): a record that ends after the volumes
   * means "guests allowed" only by default, so the options are spelled out.
   *
   * GUESTS ON, DELIBERATELY. sdk/system/sharing.ts has no users and no
   * passwords: a shared folder is a drop box anyone on the LAN may read and
   * add to, as YoreNet neighbors see it. So guests are allowed, no users are
   * sent (the engine then advertises only "No User Authent", and a Mac's
   * Chooser offers Guest alone), and no volume is guest-denied or has a
   * password. The drop-box rule itself is this host's (`#mustOwn`): a
   * volume is read-only to the engine only when the VFS refuses writes.
   * Volume flags ask for the optional calls the host answers: without
   * `hostsDesktop` the engine keeps each volume's Desktop database itself (so
   * a Finder never makes a "Desktop" file in the share), and without
   * `canMove` it answers FPMoveAndRename with CallNotSupported (in a drop
   * box a Mac may not move what was there; a file it just dropped sits at the
   * top level, the only place it may be).
   * Session timing is the engine's default, sent explicitly.
   */
  static encodeServerStart(
    name: string,
    volumes: readonly VolumeSpec[],
    options: { hostsDesktop?: boolean; canMove?: boolean } = {},
  ): Uint8Array {
    const flags =
      (options.hostsDesktop ? VOLUME_FLAG.hostsDesktop : 0) |
      (options.canMove ? VOLUME_FLAG.canMove : 0);
    const writer = new RecordWriter().str(name).u16(volumes.length);
    for (const v of volumes)
      writer
        .u16(v.volumeID)
        .u8((v.readOnly ? VOLUME_FLAG.readOnly : 0) | flags)
        .str(v.name);
    writer.u16(SERVER_OPTION_GUESTS).u16(0); // guests allowed; no users
    writer.u16(volumes.length);
    for (const v of volumes) writer.u16(v.volumeID).u8(0).u8(0); // guests in; no password
    return writer.u32(TICKLE_INTERVAL_MS).u32(SESSION_TIMEOUT_MS).done();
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

  /** Files a Mac has open for writing now (a copy in progress): what a
   *  stop would leave unfinished. */
  get filesBeingWritten(): number {
    const nodes = new Set<Node>();
    for (const fork of this.#forks.values()) if (fork.write) nodes.add(fork.node);
    return nodes.size;
  }

  /** Answers one volume call with its reply record. Never throws. Calls run
   *  one at a time; each is answered within CALL_TIMEOUT_MS of arriving
   *  (miscErr), and a call answered that way is abandoned: if it has not
   *  started it never runs, and if it is running it keeps nothing it would
   *  have registered (a fork). The next call still waits for it to end, so
   *  calls never overlap. */
  async handle(call: AtRecord): Promise<Uint8Array> {
    // Stopping: the engine's own closes (and any read or write still
    // finishing on a fork it has open) go through; nothing new starts.
    if (this.#closing && !(call.op >= OP.forkRead && call.op <= OP.forkClose)) {
      this.#log(`${opName(call.op)} refused: the server is stopping`);
      return encodeRecord({
        id: call.id,
        op: call.op,
        status: AFP.miscErr,
        payload: new TextEncoder().encode("the server is stopping"),
      });
    }
    const token: CallToken = { abandoned: false };
    this.#activity++;
    this.#inFlight++;
    const run = this.#queue
      .then(() => (token.abandoned ? null : this.#run(call, token)))
      .finally(() => {
        this.#activity++;
        this.#inFlight--;
      });
    this.#queue = run.then(
      () => undefined,
      () => undefined,
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<Uint8Array>((resolve) => {
      timer = setTimeout(() => {
        token.abandoned = true;
        this.#warn(`${opName(call.op)} timed out after ${String(this.#callTimeout)} ms`);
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
    const answered = run.then((reply) => reply ?? timeout);
    return Promise.race([answered, timeout]).finally(() => {
      clearTimeout(timer);
    });
  }

  async #run(call: AtRecord, token: CallToken): Promise<Uint8Array> {
    const started = this.#now();
    let status = 0;
    let payload: Uint8Array = new Uint8Array(0);
    let what = "";
    try {
      const r = new RecordReader(call.payload);
      const out = new RecordWriter();
      what = await this.#dispatch(call.op, r, out, token);
      payload = out.done();
    } catch (error) {
      status = afpCodeOf(error);
      const message = error instanceof Error ? error.message : String(error);
      what ||= message;
      payload = new TextEncoder().encode(message);
      // A refusal the host decided (not found, the drop box's access
      // denied, exists, …) is the protocol working; anything that is not
      // one — a VFS error, a write the VFS did not keep — is a fault.
      if (
        !(error instanceof AfpError || error instanceof DesktopDbError) ||
        (status === AFP.miscErr && !(error instanceof AfpError && error.quiet))
      )
        this.#warn(`${opName(call.op)} failed: ${message}`);
    }
    this.#log(
      `${opName(call.op)} ${what} → ${String(status)}${payload.length ? ` ${String(payload.length)} B` : ""} (${String(this.#now() - started)} ms)`,
    );
    return encodeRecord({ id: call.id, op: call.op, status, payload });
  }

  /**
   * Server stop, first half: asks for the stop (`stop`: sends serverStop)
   * and waits for the engine's answer. With `graceMs`, the engine has told
   * every Mac the server is going down and keeps serving until then, and so
   * does this; after it (at once without one) only fork calls on forks
   * already open are taken. serverStop completes only once every volume
   * call is answered (the engine closes each session's forks one at a time,
   * after any command in progress), so the wait goes on for as long as
   * volume calls keep running: it ends early, with null, only when none has
   * started or finished for `idleMs` after the grace (or after `maxMs`
   * past it in all).
   *
   * A write the engine closes after the grace is NOT committed: the Mac
   * did not finish it (it would have closed the fork itself), so keeping
   * the bytes would leave a truncated file in the share. Its file is
   * removed at close() when the Mac made it in this run.
   */
  async stopping<T>(
    stop: () => Promise<T>,
    idleMs: number,
    maxMs: number,
    graceMs = 0,
  ): Promise<T | null> {
    // A stop with a grace period keeps serving until it ends (the engine
    // has warned every Mac and goes on answering them), so a copy the Mac
    // finishes in time is kept; only then does this stop taking new work.
    const graceEnd = Date.now() + graceMs;
    const grace =
      graceMs > 0
        ? new Promise<void>((resolve) => setTimeout(resolve, graceMs)).then(() => {
            this.#closing = true;
          })
        : null;
    if (!grace) this.#closing = true;
    const end = graceEnd + maxMs;
    const settled = Promise.resolve()
      .then(stop)
      .then(
        (value) => ({ value }),
        () => ({ value: null }),
      );
    for (let seen = this.#activity; ; ) {
      const wait = Math.min(idleMs, end - Date.now());
      if (wait <= 0) return null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tick = new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          resolve(null);
        }, wait);
      });
      const result = await Promise.race([settled, tick]);
      clearTimeout(timer);
      if (result) return result.value;
      // Still waiting: go on through the grace period, and after it while
      // calls are running or have run since.
      // The quiet window counts only after the grace: the engine closes the
      // sessions when it ends.
      if (this.#inFlight === 0 && this.#activity === seen && Date.now() - idleMs >= graceEnd)
        return null;
      seen = this.#activity;
    }
  }

  /**
   * Server stop, second half. Call it after stopping() (the engine has
   * answered serverStop, or went quiet), with the station still running:
   *   1. nothing new is taken — only fork calls, so the closes the engine
   *      makes while it ends its sessions still commit;
   *   2. every call already handed in finishes (each commit is a validated
   *      forkClose, answered to the engine, before the stop goes on), up to
   *      one CALL_TIMEOUT_MS;
   *   3. what is still open is released. A write the Mac never closed is
   *      never committed (only a validated forkClose the Mac made writes),
   *      and a file the Mac was still writing is removed
   *      (`#removeUnfinished`); the file sessions end.
   */
  async close(): Promise<void> {
    this.#closing = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const drained = (async () => {
      for (let queue = this.#queue; ; queue = this.#queue) {
        await queue;
        if (queue === this.#queue) return true;
      }
    })();
    const late = new Promise<false>((resolve) => {
      timer = setTimeout(() => {
        resolve(false);
      }, this.#callTimeout);
    });
    if (!(await Promise.race([drained, late])))
      this.#warn(`stopping: volume calls still running after ${String(this.#callTimeout)} ms`);
    clearTimeout(timer);
    const unfinished = this.#unfinished.splice(0);
    for (const fork of this.#forks.values()) {
      if (fork.write) unfinished.push(fork);
      fork.buffer = null;
      fork.blob = null;
    }
    this.#forks.clear();
    await this.#removeUnfinished(unfinished);
    const sessions = [...this.#sessions.values()];
    this.#sessions.clear();
    await Promise.allSettled(sessions.map(async (s) => (await s).end()));
    await this.#desktopDb?.flush();
  }

  /**
   * A file the Mac was still writing when the server stopped is half a
   * copy: the Mac reports the copy failed, and nothing partial stays in the
   * share. Its writes were never committed (stopping()); the record the
   * Mac made for it in this run is removed, by id, if it is still that
   * record and still inside the volume. A file that was there before the
   * run is never touched (a Mac cannot write one anyway: `#mustOwn`).
   */
  async #removeUnfinished(forks: readonly Fork[]): Promise<void> {
    const seen = new Set<Node>();
    for (const { volume, node } of forks) {
      if (seen.has(node)) continue;
      seen.add(node);
      if (!volume.dropped.has(node.cnid) || node.vfsId === null) continue;
      try {
        const now = await this.#vfs.pathFor(node.vfsId);
        const root = volume.spec.path;
        if (now === null || !now.startsWith(root + "/")) continue;
        const gone = await this.#vfs.statById(node.vfsId);
        await this.#vfs.removeById(node.vfsId);
        volume.dropped.delete(node.cnid);
        if (gone) volume.adjustUsed(-(dataSize(gone) + rsrcSize(gone)));
        this.#warn(
          `the server stopped while a Mac was copying ${now}: the unfinished file was removed`,
        );
      } catch (error) {
        this.#warn(
          // Retain native template coercion of arbitrary host failures, including Symbol throwing.
          // oxlint-disable-next-line typescript/restrict-template-expressions
          `could not remove the unfinished copy ${node.path}: ${error instanceof Error ? error.message : error}`,
        );
      }
    }
  }

  #volume(id: number): Volume {
    return this.#volumes.get(id) ?? fail(AFP.paramErr, `no volume ${String(id)}`);
  }

  async #dispatch(
    op: number,
    r: RecordReader,
    out: RecordWriter,
    token: CallToken,
  ): Promise<string> {
    if (op >= OP.forkRead && op <= OP.forkClose) return this.#forkOp(op, r, out);
    const volume = this.#volume(r.u16());
    switch (op) {
      case OP.volumeInfo: {
        await this.#validate(volume, volume.root);
        const root = await this.#vfs.stat(volume.spec.path);
        const { free, total } = await this.#space(volume);
        out
          .u16(0)
          .u32(afpTime(createdOf(root)))
          .u32(afpTime(root?.modifiedAt))
          .u64(free)
          .u64(total)
          .u32(4096);
        return volume.spec.name;
      }
      case OP.volumeEnumerate: {
        const dir = await this.#resolve(volume, r.u32(), r.str());
        if (!dir.dir) fail(AFP.objectTypeErr, `${dir.path} is not a folder`);
        const children = await this.#children(volume, dir);
        out.u16(Math.min(children.length, 0xffff));
        for (const child of children.slice(0, 0xffff)) await this.#info(out, volume, child);
        return `${dir.path} (${String(children.length)})`;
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
      case OP.volumeCreateDirectory: {
        const { whole } = this.#vfs;
        if (!whole)
          return fail(AFP.accessDenied, `new folders are not accepted (${volume.spec.name})`);
        const dir = await this.#resolve(volume, r.u32(), "");
        const name = r.str();
        this.#mustOwn(volume, dir, "write in");
        const path = childPath(dir.path, name);
        await this.#mustBeFree(dir, path, name);
        const entry = await whole.mkdir(path);
        volume.invalidate(dir.cnid);
        out.u32(volume.nodeFor(entry, dir).cnid);
        return path;
      }
      case OP.volumeMove: {
        const { whole } = this.#vfs;
        if (!whole) return fail(AFP.callNotSupported, "this volume cannot move items");
        const node = await this.#resolve(volume, r.u32(), r.str());
        const dir = await this.#resolve(volume, r.u32(), "");
        const name = r.str();
        this.#mustOwn(volume, node, "move");
        if (!dir.dir) return fail(AFP.objectTypeErr, `${dir.path} is not a folder`);
        if (dir === node || dir.path.startsWith(`${node.path}/`))
          return fail(AFP.cantMove, `${node.path} cannot go into itself`);
        const to = name
          ? childPath(dir.path, name)
          : dir.path + node.path.slice(node.path.lastIndexOf("/"));
        if (to === node.path) return to;
        await this.#mustBeFree(dir, to, toMacName(to.slice(dir.path.length + 1)), node.path);
        await whole.moveById(node.vfsId ?? fail(AFP.miscErr, `${node.path} has no record id`), to);
        volume.moved(node, to, dir.cnid);
        return to;
      }
      case OP.volumeDelete: {
        const node = await this.#resolve(volume, r.u32(), r.str());
        this.#mustOwn(volume, node, "delete");
        for (const [handle, fork] of this.#forks)
          if (fork.node === node)
            fail(AFP.accessDenied, `${node.path} is open (#${String(handle)})`);
        const id = node.vfsId ?? fail(AFP.miscErr, `${node.path} has no record id`);
        const gone = await this.#vfs.statById(id);
        await this.#vfs.removeById(id);
        volume.dropped.delete(node.cnid);
        if (this.#desktopDb) {
          const volKey = await this.#volumeKey(volume);
          await this.#desktopDb.removeRecord(volKey, id);
        }
        if (gone) volume.adjustUsed(-(dataSize(gone) + rsrcSize(gone)));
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
        await this.#vfs.renameById(
          node.vfsId ?? fail(AFP.miscErr, `${node.path} has no record id`),
          {
            name: to.slice(parent.path.length + 1),
          },
        );
        volume.moved(node, to, parent.cnid);
        return node.path;
      }
      case OP.forkOpen: {
        const node = await this.#resolve(volume, r.u32(), r.str());
        const rsrc = r.u8() === 1;
        const mode = r.u16();
        if (node.dir) fail(AFP.objectTypeErr, `${node.path} is a folder`);
        if (this.#forks.size >= this.#limits.forks)
          fail(AFP.tooManyFilesOpen, `${String(this.#limits.forks)} forks are open already`);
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
        // Answered already (timed out): register nothing the engine will
        // never close.
        if (token.abandoned) return fail(AFP.miscErr, `${node.path}: abandoned`);
        const handle = this.#nextFork++;
        this.#forks.set(handle, fork);
        out.u32(handle);
        return `${node.path}${rsrc ? " [rsrc]" : ""} ${write ? "rw" : "r"} #${String(handle)}`;
      }
      case OP.volumeSetInfo:
        return this.#setInfo(volume, r);
      case OP.dtGetIcon:
      case OP.dtGetIconInfo:
      case OP.dtAddIcon:
      case OP.dtAddAppl:
      case OP.dtRemoveAppl:
      case OP.dtGetAppl:
      case OP.dtGetComment:
      case OP.dtSetComment:
        return this.#dtOp(op, volume, r, out);
      default:
        return fail(AFP.paramErr, `unknown volume op ${opName(op)}`);
    }
  }

  /** Stable Desktop DB key for a shared volume: its root folder's VFS id
   *  (falls back to its path if the VFS gave the root no id). */
  async #volumeKey(volume: Volume): Promise<string> {
    const root = await this.#vfs.stat(volume.spec.path);
    return typeof root?.id === "string" && root.id ? root.id : volume.spec.path;
  }

  /** Resolves a stored VFS record id inside `volume` back to its live parent
   *  directory CNID and Mac name, verifying no hidden ancestor. Returns null
   *  when the record is gone, moved outside the volume, hidden, or a folder. */
  async #resolveApplTarget(
    volume: Volume,
    recordId: string,
  ): Promise<{ dirID: number; name: string } | null> {
    const currentPath = await this.#vfs.pathFor(recordId);
    const root = volume.spec.path;
    if (!currentPath || !currentPath.startsWith(root + "/")) return null;
    const segments = currentPath
      .slice(root.length + 1)
      .split("/")
      .filter(Boolean);
    if (!segments.length) return null;
    let dir = volume.root;
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = checkedInvariant(segments[i], "required segment");
      const children = await this.#children(volume, dir);
      const child = children.find((c) => c.node.path === `${dir.path}/${seg}`);
      if (!child || !child.node.dir) return null;
      dir = child.node;
    }
    const leafSeg = checkedInvariant(segments.at(-1), "required leaf segment");
    const children = await this.#children(volume, dir);
    const leaf = children.find(
      (c) => c.node.vfsId === recordId || c.node.path === `${dir.path}/${leafSeg}`,
    );
    if (!leaf || leaf.node.dir) return null;
    try {
      await this.#validate(volume, leaf.node);
    } catch {
      return null;
    }
    return { dirID: dir.cnid, name: leaf.macName };
  }

  /** Persistent Desktop database calls (0x50–0x57, Embed/README.md). */
  async #dtOp(op: number, volume: Volume, r: RecordReader, out: RecordWriter): Promise<string> {
    const db = this.#desktopDb;
    if (!db) return fail(AFP.callNotSupported, "desktop database not hosted");
    await this.#validate(volume, volume.root);
    const volKey = await this.#volumeKey(volume);
    switch (op) {
      case OP.dtGetIcon: {
        const creator = r.u32();
        const fileType = r.u32();
        const iconType = r.u8();
        const icon = await db.getIcon(volKey, creator, fileType, iconType);
        if (!icon) return fail(AFP.itemNotFound, "icon not found");
        out.u32(icon.tag).bytes(icon.bitmap);
        return `${volume.spec.name} icon ${creator.toString(16)}/${fileType.toString(16)}`;
      }
      case OP.dtGetIconInfo: {
        const creator = r.u32();
        const index = r.u16();
        const info = await db.getIconInfo(volKey, creator, index);
        if (!info) return fail(AFP.itemNotFound, "icon info not found");
        out.u32(info.tag).u32(info.fileType).u8(info.iconType).u16(info.size);
        return `${volume.spec.name} iconInfo ${creator.toString(16)} #${String(index)}`;
      }
      case OP.dtAddIcon: {
        if (volume.spec.readOnly) return fail(AFP.volLocked, `${volume.spec.name} is read-only`);
        const creator = r.u32();
        const fileType = r.u32();
        const iconType = r.u8();
        const tag = r.u32();
        const bitmap = r.rest();
        await db.addIcon(volKey, creator, fileType, iconType, tag, bitmap);
        return `${volume.spec.name} addIcon ${creator.toString(16)}/${fileType.toString(16)}`;
      }
      case OP.dtAddAppl: {
        if (volume.spec.readOnly) return fail(AFP.volLocked, `${volume.spec.name} is read-only`);
        const creator = r.u32();
        const tag = r.u32();
        const dirID = r.u32();
        const name = r.str();
        const node = await this.#resolve(volume, dirID, name);
        if (node.dir) return fail(AFP.objectTypeErr, `${node.path} is a folder`);
        const id = node.vfsId ?? fail(AFP.miscErr, `${node.path} has no record id`);
        await db.addAppl(volKey, creator, tag, id);
        return `${volume.spec.name} addAppl ${creator.toString(16)} → ${node.path}`;
      }
      case OP.dtRemoveAppl: {
        if (volume.spec.readOnly) return fail(AFP.volLocked, `${volume.spec.name} is read-only`);
        const creator = r.u32();
        const dirID = r.u32();
        const name = r.str();
        const node = await this.#resolve(volume, dirID, name);
        const id = node.vfsId ?? fail(AFP.itemNotFound, `${node.path} has no record id`);
        if (!(await db.removeAppl(volKey, creator, id)))
          return fail(AFP.itemNotFound, "APPL mapping not found");
        return `${volume.spec.name} removeAppl ${creator.toString(16)} ${node.path}`;
      }
      case OP.dtGetAppl: {
        const creator = r.u32();
        const index = r.u16();
        if (index < 1) return fail(AFP.itemNotFound, "APPL index < 1");
        const entries = await db.getAppls(volKey, creator);
        let found = 0;
        for (const entry of entries) {
          const target = await this.#resolveApplTarget(volume, entry.recordId);
          if (!target) {
            await db.removeAppl(volKey, creator, entry.recordId);
            continue;
          }
          found++;
          if (found === index) {
            out.u32(entry.tag).u32(target.dirID).str(target.name);
            return `${volume.spec.name} getAppl ${creator.toString(16)} #${String(index)} → ${target.name}`;
          }
        }
        return fail(AFP.itemNotFound, "APPL mapping not found");
      }
      case OP.dtGetComment: {
        const nodeID = r.u32();
        const node = await this.#resolve(volume, nodeID, "");
        const id = node === volume.root ? volKey : (node.vfsId ?? fail(AFP.itemNotFound, "no id"));
        const bytes = await db.getComment(volKey, id);
        if (!bytes) return fail(AFP.itemNotFound, "comment not found");
        out.bytes(bytes);
        return `${node.path} getComment (${String(bytes.length)} B)`;
      }
      case OP.dtSetComment: {
        if (volume.spec.readOnly) return fail(AFP.volLocked, `${volume.spec.name} is read-only`);
        const nodeID = r.u32();
        const bytes = r.rest();
        const node = await this.#resolve(volume, nodeID, "");
        const id =
          node === volume.root ? volKey : (node.vfsId ?? fail(AFP.miscErr, "record has no id"));
        const existed = await db.setComment(volKey, id, bytes);
        if (bytes.length === 0 && !existed) return fail(AFP.itemNotFound, "comment not found");
        return `${node.path} setComment (${String(bytes.length)} B)`;
      }
      default:
        return fail(AFP.callNotSupported, `unknown dt op ${opName(op)}`);
    }
  }

  async #forkOp(op: number, r: RecordReader, out: RecordWriter): Promise<string> {
    const handle = r.u32();
    // Handles are never reused, so a close of one this run issued and
    // already released (closed, or dropped by a failed check) changes
    // nothing and is answered as done. At a server stop the engine sends
    // forkClose twice for each fork a session still has open (measured: the
    // session ends, then AFPServerCore.stop() closes its handler again).
    if (op === OP.forkClose && !this.#forks.has(handle) && handle >= 1 && handle < this.#nextFork)
      return `#${String(handle)} (already closed)`;
    const fork = this.#forks.get(handle) ?? fail(AFP.paramErr, `no fork #${String(handle)}`);
    const label = `#${String(handle)}`;
    if (op !== OP.forkClose) {
      try {
        await this.#validate(fork.volume, fork.node, fork.write);
      } catch (error) {
        // The record left the share (hidden, moved, deleted, unshared):
        // the handle is closed and its buffer dropped, nothing committed.
        // A write cut off this way is unfinished: at the stop, the half
        // copy is removed like one the engine closed (#removeUnfinished).
        this.#forks.delete(handle);
        if (fork.write) this.#unfinished.push(fork);
        fork.buffer = null;
        fork.blob = null;
        throw error;
      }
    }
    switch (op) {
      case OP.forkRead: {
        const offset = bounded(r.u64(), Number.MAX_SAFE_INTEGER, "offset");
        const length = r.u32();
        const size = fork.buffer
          ? fork.buffer.length
          : checkedInvariant(fork.blob, "required fork.blob").size;
        const end = Math.min(size, offset + length);
        if (offset < end) {
          if (fork.buffer) out.bytes(fork.buffer.subarray(offset, end));
          else
            out.bytes(
              new Uint8Array(
                await checkedInvariant(fork.blob, "required fork.blob")
                  .slice(offset, end)
                  .arrayBuffer(),
              ),
            );
        }
        return `${label} @${String(offset)}+${String(length)}`;
      }
      case OP.forkWrite: {
        // Both bounded BEFORE any arithmetic or growth: RecordReader refuses
        // a u64 past 2^53 (a RangeError, paramErr), the offset is held to
        // the fork limit on its own, and so is the end — a sparse write at a
        // huge offset would otherwise allocate everything up to it.
        const offset = bounded(r.u64(), this.#limits.fork, "fork offset");
        const data = r.rest();
        if (!fork.write || !fork.buffer) return fail(AFP.accessDenied, `${label} is read-only`);
        const end = bounded(offset + data.length, this.#limits.fork, "fork end");
        if (end > fork.buffer.length) this.#grow(fork, end);
        fork.buffer.set(data, offset);
        fork.dirty = true;
        out.u64(end);
        return `${label} @${String(offset)}+${String(data.length)}`;
      }
      case OP.forkGetLength: {
        out.u64(
          fork.buffer ? fork.buffer.length : checkedInvariant(fork.blob, "required fork.blob").size,
        );
        return label;
      }
      case OP.forkSetLength: {
        const length = bounded(r.u64(), this.#limits.fork, "fork length");
        if (!fork.write || !fork.buffer) return fail(AFP.accessDenied, `${label} is read-only`);
        if (length > fork.buffer.length) this.#grow(fork, length);
        else fork.buffer = fork.buffer.subarray(0, length);
        fork.dirty = true;
        return `${label} → ${String(length)}`;
      }
      case OP.forkClose: {
        // The handle is released whatever happens. A dirty fork is written
        // only after the same use-time check as every other op, plus the
        // ownership rule: if the record was hidden, moved, deleted, replaced
        // or unshared since the last write, nothing is written and the
        // Mac gets the error.
        this.#forks.delete(handle);
        try {
          if (fork.write && fork.dirty && this.#closing) {
            // The engine closing a fork the Mac left open as the server
            // stops: an unfinished write (see stopping()).
            // close() reports it, once per file, as it removes the file.
            this.#unfinished.push(fork);
            throw new AfpError(
              AFP.miscErr,
              `${fork.node.path}: the server stopped before the write finished`,
              true,
            );
          }
          if (fork.write && fork.dirty) {
            try {
              await this.#validate(fork.volume, fork.node, true);
              this.#mustOwn(fork.volume, fork.node, "write");
              await this.#commit(fork);
            } catch (error) {
              // Whatever the reason (even a refusal: the folder was unshared
              // as the Mac closed), the Mac's bytes are gone; say so.
              const why = error instanceof Error ? error.message : String(error);
              this.#warn(
                `dropped a write: ${fork.node.path}${fork.rsrc ? " [rsrc]" : ""} (${why})`,
              );
              throw error;
            }
          }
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
      fail(AFP.diskFull, `writes in progress already hold ${String(this.bufferedBytes)} bytes`);
  }

  /** Grows a write buffer to `length` (bounded by the caller). */
  #grow(fork: Fork, length: number): void {
    const buffer = checkedInvariant(fork.buffer, "required fork.buffer");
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

  /** Only a file the Mac dropped in this run may be changed, except in a folder
   *  that is the Macs' as a whole. */
  #mustOwn(volume: Volume, node: Node, what: string): void {
    if (volume.spec.readOnly) fail(AFP.volLocked, `${volume.spec.name} is read-only`);
    if (node === volume.root && what !== "write in")
      fail(AFP.accessDenied, `may not ${what} the shared folder itself`);
    if (!this.#vfs.whole && !volume.dropped.has(node.cnid))
      fail(AFP.accessDenied, `may not ${what} ${node.path}: Macs may only add new files`);
    if (!this.#vfs.isWritablePath(node.path))
      fail(AFP.accessDenied, `${node.path} is not writable`);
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
    if (!this.#vfs.whole && dir !== volume.root)
      fail(AFP.accessDenied, `new files go directly in ${volume.spec.name}, not in its folders`);
    const path = childPath(dir.path, name);
    if (!this.#vfs.isWritablePath(path)) fail(AFP.accessDenied, `${dir.path} is not writable`);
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
    if (!this.#vfs.whole && !volume.dropped.has(node.cnid))
      return `${node.path} (not the Mac's: nothing kept)`;
    if (!(bitmap & SET_FINDER_INFO) || node.dir) return `${node.path} (nothing kept)`;
    const code = (at: number) => String.fromCharCode(...info.subarray(at, at + 4));
    const flags =
      ((checkedInvariant(info[8], "required info[8]") << 8) |
        checkedInvariant(info[9], "required info[9]")) &
      ~HAS_BEEN_INITED;
    await this.#vfs.patchById(
      node.vfsId ?? fail(AFP.miscErr, `${node.path} has no record id`),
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

  /** Writes a validated fork BY RECORD ID: a path that now names another
   *  record can never be the target. Only forkClose calls it. */
  async #commit(fork: Fork): Promise<void> {
    if (!fork.write || !fork.dirty || !fork.buffer) return;
    const id = fork.node.vfsId ?? fail(AFP.miscErr, `${fork.node.path} has no record id`);
    const bytes = fork.buffer.slice();
    const path = fork.node.path;
    const shortfall = await this.#vfs.quotaShortfall?.(bytes.length);
    if (shortfall) fail(AFP.diskFull, shortfall);
    const opts = await this.#sessionOpts(path);
    let before = 0;
    if (fork.rsrc) {
      const record = await this.#vfs.statById(id);
      before = record ? rsrcSize(record) : 0;
      const forks: Record<string, Blob> = {};
      const current = record?.forks;
      if (current && typeof current === "object")
        for (const [name, blob] of Object.entries(current))
          if (blob instanceof Blob) forks[name] = blob;
      if (bytes.length) forks.rsrc = new Blob([bytes]);
      else delete forks.rsrc;
      const kept = await this.#vfs.patchById(
        id,
        { forks: Object.keys(forks).length ? forks : null } as FileRecord,
        opts,
      );
      // The answer is what was stored: say "commit" only for bytes the VFS
      // kept (a patch it took for a no-op once dropped a resource fork).
      if (rsrcSize(kept) !== bytes.length)
        fail(
          AFP.miscErr,
          `${path}: the resource fork was not kept (${String(rsrcSize(kept))} B stored)`,
        );
    } else {
      // A whole-record write keeps the id; carry the Mac fields across it.
      const current = await this.#vfs.statById(id);
      before = current ? dataSize(current) : 0;
      const record: Record<string, unknown> = {
        type: "file",
        creator: MAC_MADE,
        blob: new Blob([bytes]),
        size: bytes.length,
      };
      for (const key of ["mime", "macType", "macCreator", "finderFlags", "forks"] as const)
        if (current && current[key] !== undefined && current[key] !== null)
          record[key] = current[key];
      const kept = await this.#vfs.writeById(id, record as FileRecord, opts);
      if (typeof kept.size === "number" && kept.size !== bytes.length)
        fail(AFP.miscErr, `${path}: the data was not kept (${String(kept.size)} B stored)`);
    }
    fork.dirty = false;
    // From here it is the user's, not half a copy to be cleared away.
    if (this.#vfs.whole) fork.volume.dropped.delete(fork.node.cnid);
    // Written whole since: no longer an unfinished copy of this file.
    for (let i = this.#unfinished.length - 1; i >= 0; i--)
      if (
        checkedInvariant(this.#unfinished[i], "required this.#unfinished[i]").node === fork.node &&
        checkedInvariant(this.#unfinished[i], "required this.#unfinished[i]").rsrc === fork.rsrc
      )
        this.#unfinished.splice(i, 1);
    fork.volume.invalidate(fork.node.parent);
    fork.volume.adjustUsed(bytes.length - before);
    this.#log(`commit ${path}${fork.rsrc ? " [rsrc]" : ""} ${String(bytes.length)} B`);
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
      node = volume.node(dirID) ?? fail(AFP.objectNotFound, `no node ${String(dirID)}`);
      // The engine's own client may name the root by the volume's name.
      if (dirID === 2 && comps.length === 1 && comps[0] === volume.spec.name)
        return this.#validate(volume, node);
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
      return fail(AFP.objectNotFound, `no ${JSON.stringify(comp)} in ${node.path}`);
    }
    return this.#validate(volume, node);
  }

  /**
   * The use-time check every op goes through (the invariant at the top):
   * the share is live; the record still exists, found by its VFS id (a
   * rename in place is followed, a move to another folder is refused);
   * its current path is inside the shared root; nothing from the root to
   * it is hidden. A node that fails is forgotten.
   */
  async #validate(volume: Volume, node: Node, write = false): Promise<Node> {
    const root = volume.spec.path;
    if (!this.#isShared(root))
      return fail(AFP.accessDenied, `${volume.spec.name} is no longer shared`);
    if (write && (volume.spec.readOnly || !this.#vfs.isWritablePath(node.path)))
      return fail(AFP.accessDenied, `${node.path} is not writable`);
    let path = node.path;
    if (node.vfsId !== null) {
      const now = await this.#vfs.pathFor(node.vfsId);
      if (now === null) return this.#gone(volume, node, "is gone");
      if (now !== path) {
        const dirOf = (p: string) => p.slice(0, p.lastIndexOf("/"));
        if (dirOf(now) !== dirOf(path)) return this.#gone(volume, node, `moved to ${now}`);
        path = now;
      }
    }
    if (path !== root && !path.startsWith(root + "/"))
      return this.#gone(volume, node, "is outside the share");
    const rootEntry = await this.#vfs.stat(root);
    if (!rootEntry || rootEntry.hidden) return fail(AFP.objectNotFound, `${root} is gone`);
    let at = root;
    for (const segment of path.slice(root.length).split("/").filter(Boolean)) {
      at += "/" + segment;
      const entry = await this.#vfs.stat(at);
      if (!entry || entry.hidden) return this.#gone(volume, node, `${at} is hidden or gone`);
      if (node.vfsId === null && at === path && typeof entry.id === "string")
        return this.#gone(volume, node, "is a different record now");
    }
    node.path = path;
    return node;
  }

  #gone(volume: Volume, node: Node, why: string): never {
    volume.forget(node);
    volume.invalidate(node.parent);
    return fail(AFP.objectNotFound, `${node.path} ${why}`);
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

  /**
   * A volume's sizes for the Finder. AFP sends only free and total; the
   * Finder's window header shows "<total − free> in disk, <free>
   * available". So:
   * - free: what one copy may use — the store's real free space, the
   *   per-fork cap and the room left in the write buffers, whichever is
   *   least (0 on a read-only volume) — so the Finder refuses an oversized
   *   copy before it starts rather than failing midway;
   * - total: the bytes actually in the folder (what a Mac can see: data
   *   and resource forks of every visible file) plus that free space, so
   *   "in disk" is the folder's real size.
   * Both stay within AFP 2.x's 2 GB − 1, free never above total; a folder
   * bigger than that shows as full to the limit, never as a wrapped number.
   */
  async #space(volume: Volume): Promise<{ free: number; total: number }> {
    const used = await this.#usedBytes(volume);
    let free = 0;
    if (!volume.spec.readOnly) {
      const real = (await this.#vfs.freeBytes?.()) ?? null;
      free = Math.min(
        real ?? Number.POSITIVE_INFINITY,
        this.#limits.fork,
        this.#limits.buffered - this.bufferedBytes,
      );
      free = Math.max(0, Math.min(Math.floor(free), AFP2_MAX_BYTES));
    }
    const inDisk = Math.max(0, Math.min(used, AFP2_MAX_BYTES - free));
    return { free, total: inDisk + free };
  }

  /** The bytes a Mac sees in the volume: every visible file's data and
   *  resource forks, hidden records and what is under them left out
   *  (bounded by USED_MAX_ENTRIES, reused for USED_TTL_MS). */
  async #usedBytes(volume: Volume): Promise<number> {
    const now = this.#now();
    if (volume.used && now - volume.used.at < USED_TTL_MS) return volume.used.bytes;
    let bytes = 0;
    let seen = 0;
    const folders = [volume.spec.path];
    walk: while (folders.length) {
      const folder = checkedInvariant(folders.pop(), "required folders.pop()");
      for (const entry of await this.#vfs.list(folder)) {
        if (entry.hidden || typeof entry.name !== "string" || !entry.name) continue;
        if (++seen > USED_MAX_ENTRIES) break walk;
        if (FOLDER_TYPES.has(String(entry.type))) folders.push(`${folder}/${entry.name}`);
        else bytes += dataSize(entry) + rsrcSize(entry);
      }
    }
    volume.used = { at: now, bytes };
    return bytes;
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
    const macNames = macNamesFor(entries.map((e) => checkedInvariant(e.name, "required e.name")));
    const children = entries.map((entry, i) => ({
      node: volume.nodeFor(entry, dir),
      entry,
      macName: checkedInvariant(macNames[i], "required macNames[i]"),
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

/** A listing entry's data size without reading it: its `size`, or an
 *  inline text body's UTF-8 length (notes carry no size); else 0. */
function dataSize(entry: FileEntry): number {
  if (typeof entry.size === "number") return entry.size;
  return typeof entry.body === "string" ? new TextEncoder().encode(entry.body).length : 0;
}

function rsrcSize(entry: FileEntry): number {
  const lengths = entry.forkLengths;
  if (lengths && typeof lengths === "object" && "rsrc" in lengths)
    return typeof lengths.rsrc === "number" ? lengths.rsrc : 0;
  const forks = entry.forks;
  if (!forks || typeof forks !== "object" || !("rsrc" in forks)) return 0;
  const rsrc = forks.rsrc;
  return rsrc instanceof Blob ? rsrc.size : 0;
}

/** 32 bytes of Finder info: FInfo (type, creator, flags) + an empty FXInfo. */
function finderInfo(entry: FileEntry): Uint8Array {
  const { macType, macCreator } = typeCreatorFor(
    entry.name ?? "",
    typeof entry.macType === "string" && typeof entry.macCreator === "string"
      ? { macType: entry.macType, macCreator: entry.macCreator }
      : null,
    entry.type ?? "",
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
