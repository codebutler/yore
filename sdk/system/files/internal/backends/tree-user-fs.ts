// userFS storage over a literal file tree plus a metadata store (#2558,
// docs/yorefs-storage.md). The shared inode engine (user-fs-core.ts) keeps
// every path, version and session rule; this adapter only decides where each
// fact lives:
//
//   - names, membership, live lengths and bytes are the tree under `home/`;
//     a list is a directory listing and a size is the file's;
//   - identity, Yore attributes, history rows, sessions and burst state are
//     metadata rows (`entries`, `versions`, `sessions`, `states`);
//   - history payloads, named forks and staged bytes are files under
//     `private/`.
//
// A tree item with no entry row is an ordinary file or folder. Its id is its
// path (`p:<path>`) until an operation promises identity (any write, rename,
// session or version), which stores that same id in a row, so an id handed
// out once never changes.
//
// The engine runs each operation against an in-memory overlay: reads go to
// the tree and to short metadata reads, writes are buffered. When the
// operation returns, the overlay becomes a plan. A plan that is one byte
// replacement (an autosave inside a burst) or metadata only commits directly.
// Anything that couples the two stores — capturing the pre-edit file while
// installing its replacement, a move with attached identity, forks, deletion —
// follows the doc's intent protocol: stage new bytes privately, commit an
// intent row holding every owed filesystem step and metadata write, apply the
// steps (each replayable), then commit the metadata and drop the intent in
// one transaction. `ready()` replays committed intents before serving.
//
// History keeps the pre-edit file without copying it: a version may point at
// the live file's generation; when that generation is replaced or the
// record moves on, the live file is moved to a private history name first.
//
// Every operation is serialized: one owner per profile (#2568).
//
// Debug: localStorage["yore.files.treeDebug"]="1" → `[vfs-tree]` lines.

import { readLocalStorage } from "../../../../platform/storage.ts";
import { YoreError } from "../../../../std/errors.ts";
import { mimeForName } from "../mime.ts";
import type { LedgerStore, LedgerVersion } from "../version-ledger.ts";
import { createUserFs } from "../user-fs-core.ts";
import type { PruneRow, RecordVersionState, SessionRow } from "../versions-policy.ts";
import {
  USER_FS_ROOT_ID,
  UserFsTransactionInactiveError,
  type UserFsBackend,
  type UserFsStorage,
  type UserFsWriteTransaction,
  type UserRecord,
  type VersionRow,
} from "../user-fs-contract.ts";
import type {
  ByteTree,
  ContentKind,
  CreatingRow,
  EntryRow,
  ForkRef,
  IntentRow,
  MetaStore,
  MetaTx,
  MetaWrites,
  StreamRef,
  TreeEntry,
  TreeStep,
  VersionMetaRow,
} from "./tree-store.ts";
import { APPEND_NOT_UNDONE } from "./tree-store.ts";

function dbg(...args: unknown[]) {
  if (readLocalStorage("yore.files.treeDebug") === "1") console.log("[vfs-tree]", ...args);
}

export const HOME_DIR = "home";
export const PRIVATE_DIR = "private";
const STAGE_DIR = `${PRIVATE_DIR}/stage`;
const HISTORY_DIR = `${PRIVATE_DIR}/history`;
const FORKS_DIR = `${PRIVATE_DIR}/forks`;
/** The id of an unrowed item at `path`: `p:<path>`, or `p<n>:<path>` once
 *  n earlier occupants of the path left it (moved or removed) taking their
 *  path ids with them, so a newcomer never inherits a former occupant's id. */
function pathId(path: string, salt: number): string {
  return salt ? `p${String(salt)}:${path}` : `p:${path}`;
}

function pathOfPathId(id: string): string | null {
  const match = /^p(\d*):/.exec(id);
  return match ? id.slice(match[0].length) : null;
}

function saltKey(path: string): string {
  return `salt:${path}`;
}
/** Main streams up to this size are held in memory once read, so the record's
 *  Blob outlives later changes to its file. Larger ones are the live file. */
const INLINE_BLOB_BYTES = 64 * 1024;
const READ_CONCURRENCY = 12;
const HANDED_LIMIT = 4096;
const PAYLOAD_FIELDS = ["body", "blob", "blobs", "forks"] as const;
const INVARIANT_FIELDS = ["id", "parentId", "name", "modifiedAt", "path"] as const;

export interface TreeUserFsOptions {
  /** One tree holding `home/` and `private/`. */
  readonly tree: ByteTree;
  readonly meta: MetaStore;
  readonly name: string;
  readonly ownerId?: string;
  readonly createId?: () => string;
  readonly now?: () => number;
  /** Host observations of live owners for session sweeping. */
  readonly aliveOwners?: () => Promise<Set<string> | null>;
}

export interface TreeRecoveryReport {
  /** Committed intents finished before serving. */
  readonly replayed: number;
  /** Creates that never reached their acknowledgement, removed. */
  readonly abandonedCreates: number;
  /** Staged files from operations that never reached their decision. */
  readonly abandonedStages: number;
  /** Private history/fork files nothing referenced. */
  readonly collected: number;
}

export interface TreeUserFsStorage extends UserFsStorage {
  /** What `ready()` repaired, once it has run. */
  readonly recovery: TreeRecoveryReport | null;
  /**
   * `value` with every Blob that is a tree file replaced by an independently
   * stable copy, so a caller may keep it however the file changes later
   * (IndexedDB Blobs behave so). Null when a file changed since `value` was
   * read: read again.
   */
  stabilize<T>(value: T): Promise<{ value: T } | null>;
  /** Whether `blob` is a tree file's Blob that dies with the file. */
  isTreeBlob(blob: Blob): boolean;
  /**
   * A ranged reader over the file `id` as it is now. It pins that
   * generation: until it closes, a rewrite, append, truncation or removal
   * first moves those bytes to a private name, a rename or a move to the
   * Trash is followed, and a read that races a change retries on the same
   * generation, never a newer one.
   */
  openReader(id: string): Promise<TreeReader>;
  /**
   * Takes a file someone else wrote and verified into the private stage, for
   * the next write of `record.blob` to publish by moving it (no copy). `take`
   * moves the file to the stage path given; once it has, the storage owns it.
   * Rejects, keeping nothing, when the moved file is not `bytes` long.
   */
  adoptStaged(
    take: (stagePath: string) => Promise<void>,
    bytes: number,
    attempt: string,
    replaces?: string | null,
  ): Promise<{ file: Blob; release: () => Promise<void> }>;
}

/** What publishing an adopted file needs besides the file. */
export interface AdoptOptions {
  /** The file's verified length. */
  readonly bytes: number;
  /** The caller's id for this publication attempt (recorded in the intent). */
  readonly attempt: string;
  /** The record to write, without `blob`. */
  readonly record: Record<string, unknown>;
  /** The `sha256` of the install this replaces (null: none); absent, no
   *  check. A different one now at the path refuses the publication. */
  readonly replaces?: string | null;
}

export interface TreeReader {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
  close(): Promise<void>;
}

/** Readers holding one generation of a file; `path` once it left the live
 *  tree. */
interface Pin {
  count: number;
  path: string | null;
}

/** Where a handed-out Blob's bytes are: a tree file it dies with. */
type Origin =
  | { readonly at: "live"; readonly id: string }
  | { readonly at: "private"; readonly path: string };

function join(parent: string, name: string): string {
  return parent ? `${parent}/${name}` : name;
}

function parentPathOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at < 0 ? "" : path.slice(0, at);
}

function homePath(path: string): string {
  return path ? `${HOME_DIR}/${path}` : HOME_DIR;
}

function encodeName(value: string): string {
  return encodeURIComponent(value).replace(/\./g, "%2E");
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "";
}

function storageError(error: unknown, what: string): Error {
  if (errorName(error) === "QuotaExceededError")
    return new YoreError(`Not enough storage to ${what}`, "ENOSPC");
  if (errorName(error) === APPEND_NOT_UNDONE)
    return new YoreError(
      `Could not ${what}, and part of it may remain at the end of the file: ${(error as Error).message}`,
      "EIO",
    );
  return error instanceof Error ? error : new Error(String(error));
}

function repairError(opId: string, error: unknown): YoreError<"EIO"> {
  const reason = error instanceof Error ? error.message : String(error);
  return new YoreError(
    `A storage operation (${opId}) could not finish and needs repair: ${reason}`,
    "EIO",
  );
}

function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** Deep copy that keeps Blobs (immutable) by identity, as IndexedDB's
 *  structured clone would keep their bytes. */
function cloneKeepingBlobs(value: unknown): unknown {
  if (value instanceof Blob || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(cloneKeepingBlobs);
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return structuredClone(value);
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) out[key] = cloneKeepingBlobs(field);
  return out;
}

function attrsOf(record: Record<string, unknown>): Record<string, unknown> {
  const attrs: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if ((PAYLOAD_FIELDS as readonly string[]).includes(key)) continue;
    if ((INVARIANT_FIELDS as readonly string[]).includes(key)) continue;
    if (value === undefined) continue;
    attrs[key] = cloneKeepingBlobs(value);
  }
  return attrs;
}

function sameAttrs(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const strip = (attrs: Record<string, unknown>) => {
    const { size: _size, ...rest } = attrs;
    return rest;
  };
  return sameValue(strip(a), strip(b));
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a instanceof Blob || b instanceof Blob) return false;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (a instanceof Uint8Array && b instanceof Uint8Array) {
    if (a.byteLength !== b.byteLength) return false;
    for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((key) => sameValue(Reflect.get(a, key), Reflect.get(b, key)));
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function toBase64(bytes: Uint8Array): string {
  const native = (bytes as Uint8Array & { toBase64?: () => string }).toBase64;
  if (typeof native === "function") return native.call(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    out += BASE64.charAt(a >> 2);
    out += BASE64.charAt(((a & 3) << 4) | ((b ?? 0) >> 4));
    out += b === undefined ? "=" : BASE64.charAt(((b & 15) << 2) | ((c ?? 0) >> 6));
    out += c === undefined ? "=" : BASE64.charAt(c & 63);
  }
  return out;
}

function fromBase64(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0) return null;
  const clean = text.replace(/=+$/, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let bits = 0;
  let value = 0;
  let at = 0;
  for (const char of clean) {
    value = (value << 6) | BASE64.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[at++] = (value >> bits) & 0xff;
    }
  }
  return out.subarray(0, at);
}

/** A base64 data URL whose payload re-encodes to the same text is stored as
 *  its bytes; any other body is stored as its text. */
function dataUrlBytes(body: string): { header: string; bytes: Uint8Array } | null {
  if (!body.startsWith("data:")) return null;
  const comma = body.indexOf(",");
  if (comma < 0) return null;
  const header = body.slice(0, comma);
  if (!header.endsWith(";base64")) return null;
  const payload = body.slice(comma + 1);
  const bytes = fromBase64(payload);
  if (!bytes || toBase64(bytes) !== payload) return null;
  return { header, bytes };
}

/** The main stream a record carries, as bytes to store. */
interface MainSource {
  readonly content: ContentKind;
  readonly contentType: string;
  readonly blob: Blob | null;
  /** What `body`/`blob`/`blobs` will read back as, when known now. */
  readonly presented: string | Blob | undefined;
  readonly parts: readonly Blob[];
}

function mainSourceOf(record: Record<string, unknown>): MainSource {
  const { blobs, blob, body } = record;
  if (Array.isArray(blobs)) {
    const parts = blobs.filter((part): part is Blob => part instanceof Blob);
    const type = parts[0]?.type ?? "";
    return {
      content: "blobs",
      contentType: type,
      blob: new Blob(parts, type ? { type } : undefined),
      presented: undefined,
      parts,
    };
  }
  if (blob instanceof Blob)
    return { content: "blob", contentType: blob.type, blob, presented: undefined, parts: [blob] };
  if (typeof body === "string") {
    const data = dataUrlBytes(body);
    if (data) {
      return {
        content: "data-url",
        contentType: data.header,
        blob: new Blob([data.bytes as Uint8Array<ArrayBuffer>]),
        presented: body,
        parts: [],
      };
    }
    return {
      content: "text",
      contentType: "",
      blob: new Blob([body]),
      presented: body,
      parts: [],
    };
  }
  if (body !== undefined && body !== null)
    throw new TypeError("A file's `body` must be a string; pass binary data as `blob`");
  return { content: "none", contentType: "", blob: null, presented: undefined, parts: [] };
}

/** What the store handed out for one generation of a record's streams.
 *  Handing out the same objects again is what lets the engine see that a
 *  metadata patch did not change content (identity comparison). */
interface Handed {
  gen: number;
  /** size:mtime when last seen; null right after our own write, when the
   *  generation alone identifies the bytes (one owner per profile). */
  fingerprint: string | null;
  size: number;
  /** The main Blob is the live file, which a move or rewrite invalidates. */
  liveBacked: boolean;
  main: string | Blob | undefined;
  /** The parts the live file was last built from, for in-place appends. */
  composition: WeakRef<Blob>[];
  forks: Record<string, Blob>;
}

function fingerprintOf(entry: TreeEntry): string {
  return `${String(entry.size)}:${String(entry.modifiedAt)}`;
}

function weak(blobs: readonly Blob[]): WeakRef<Blob>[] {
  return blobs.map((blob) => new WeakRef(blob));
}

/** The parts to append when `parts` extends what the live file holds: an
 *  empty file takes any parts, otherwise `parts` must begin with the very
 *  Blobs the file was last built from. Null: rewrite instead. */
function appendTail(
  parts: readonly Blob[],
  live: Handed,
  same: (a: unknown, b: unknown) => boolean,
): Blob[] | null {
  if (live.size === 0) return parts.slice();
  const prefix = live.composition;
  if (!prefix.length || prefix.length > parts.length) return null;
  const extends_ = prefix.every((ref, i) => {
    const blob = ref.deref();
    return blob !== undefined && same(parts[i], blob);
  });
  return extends_ ? parts.slice(prefix.length) : null;
}

async function inParallel<T, R>(items: readonly T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = Array.from({ length: items.length });
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const at = next++;
      out[at] = await run(items[at] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, items.length) }, worker));
  return out;
}

function emptyWrites(): MetaWrites {
  return {
    putEntries: [],
    deleteEntries: [],
    putVersions: [],
    deleteVersions: [],
    putSessions: [],
    deleteSessions: [],
    putStates: [],
    deleteStates: [],
    counters: [],
  };
}

/** The row an ordinary tree item gets when identity is first promised. */
function unrowedEntry(id: string, parentId: string | null, entry: TreeEntry): EntryRow {
  const file = entry.kind === "file";
  return {
    id,
    parentId,
    name: entry.name,
    kind: entry.kind,
    attrs: file ? { type: "file", mime: mimeForName(entry.name) } : { type: "folder" },
    modifiedAt: entry.modifiedAt,
    content: file ? "blob" : "none",
    contentType: file ? mimeForName(entry.name) : "",
    gen: 0,
    forks: {},
  };
}

function defaultCreateId() {
  return crypto.randomUUID();
}

/** A tree item as the operation found it. */
interface Located {
  id: string;
  parentId: string | null;
  name: string;
  path: string;
  entry: TreeEntry;
  row: EntryRow | null;
}

const ROOT_ENTRY: TreeEntry = { name: "", kind: "directory", size: 0, modifiedAt: 0 };

function unfinishedError(path: string): YoreError<"EBUSY"> {
  return new YoreError(
    `${path} was left half made when Yore stopped and could not be removed yet; try again later, or after restarting Yore`,
    "EBUSY",
  );
}

/**
 * The byte tree as the storage sees it while unfinished creates whose file
 * could not be removed are about (#2558): `hidden` maps each such file's
 * tree path to its entry id. The file reads as absent (stat, list, read), so
 * no listing, path or id lookup shows its partial bytes, and nothing takes it
 * for an untracked file. A change aimed at it first retries the removal
 * (`retire`); one that still fails is EBUSY, and so does a plan that moves
 * or removes a folder holding one (`retireUnder`). With nothing hidden, every
 * call goes straight through.
 */
function guardUnfinished(
  tree: ByteTree,
  hidden: Map<string, string>,
  retire: (path: string) => Promise<boolean>,
): ByteTree {
  const free = async (path: string) => {
    if (hidden.has(path) && !(await retire(path))) throw unfinishedError(path);
  };
  const guarded: ByteTree = {
    stat: (path) => (hidden.has(path) ? Promise.resolve(null) : tree.stat(path)),
    async list(path) {
      const entries = await tree.list(path);
      return hidden.size
        ? entries.filter((entry) => !hidden.has(`${path}/${entry.name}`))
        : entries;
    },
    read(path) {
      if (!hidden.has(path)) return tree.read(path);
      const error = new Error(`Not found: ${path}`);
      error.name = "NotFoundError";
      return Promise.reject(error);
    },
    async mkdir(path) {
      await free(path);
      await tree.mkdir(path);
    },
    async write(path, data, options) {
      await free(path);
      await tree.write(path, data, options);
    },
    async truncate(path, size) {
      await free(path);
      await tree.truncate(path, size);
    },
    async move(from, to) {
      await free(from);
      await free(to);
      await tree.move(from, to);
    },
    async remove(path, options) {
      await free(path);
      await tree.remove(path, options);
    },
  };
  const moveDirectory = tree.moveDirectory?.bind(tree);
  if (moveDirectory)
    guarded.moveDirectory = async (from, to) => {
      await free(from);
      await free(to);
      await moveDirectory(from, to);
    };
  return guarded;
}

export function createTreeUserFsStorage(options: TreeUserFsOptions): TreeUserFsStorage {
  const { meta } = options;
  /** Unfinished creates whose file could not be removed: tree path → id. */
  const hidden = new Map<string, string>();
  const tree = guardUnfinished(options.tree, hidden, (path) => retire(path));
  /** Removes a hidden unfinished create: its file, then its row and marker
   *  (a row that has moved on to a newer generation stays). False when the
   *  file still cannot be removed. */
  async function retire(path: string): Promise<boolean> {
    const id = hidden.get(path);
    if (id === undefined) return true;
    try {
      await options.tree.remove(path);
    } catch (error) {
      dbg("unfinished create still cannot be removed", path, error);
      return false;
    }
    await meta.transact("readwrite", async (tx) => {
      const marker = await tx.get("creating", id);
      const row = await tx.get("entries", id);
      if (marker && row && row.gen === marker.gen) {
        await tx.delete("entries", id);
        await tx.delete("states", id);
      }
      await tx.delete("creating", id);
    });
    hidden.delete(path);
    dbg("unfinished create removed", path);
    return true;
  }

  /** Retires the half-made files inside a folder a plan moves, removes or
   *  replaces, or refuses the plan (EBUSY): a hidden file left behind would
   *  sit at a path its row no longer names. */
  async function retireUnder(path: string) {
    const prefix = `${homePath(path)}/`;
    const inside = [...hidden.keys()].filter((at) => at.startsWith(prefix));
    for (const at of inside) if (!(await retire(at))) throw unfinishedError(at);
  }

  const createId = options.createId ?? defaultCreateId;
  const now = options.now ?? Date.now;
  const handed = new Map<string, Handed>();
  let queue: Promise<unknown> = Promise.resolve();
  let disposed = false;
  let opened: Promise<void> | null = null;
  let nextVid = 1;
  let pendingRepair: { opId: string; error: unknown } | null = null;
  const pins = new Map<string, Map<number, Pin>>();
  /** Adopted files waiting to be published: the Blob read from the stage →
   *  where it is and whose attempt it is. */
  const prestaged = new WeakMap<
    Blob,
    { path: string; attempt: string; replaces: string | null | undefined }
  >();
  /** Creates whose file is still being written after their row committed
   *  (tree path → settles when it is). Operations wait for the ones they
   *  touch, so independent creates overlap. */
  const inflight = new Map<string, Promise<void>>();
  /** Waits for in-flight creates at `path` or under it. */
  async function settled(path: string) {
    if (!inflight.size) return;
    const prefix = `${path}/`;
    const waits = [...inflight].filter(([at]) => at === path || at.startsWith(prefix));
    await Promise.all(waits.map(([, done]) => done));
  }
  const livePin = (id: string, gen: number) => {
    const pin = pins.get(id)?.get(gen);
    return pin && pin.path === null ? pin : undefined;
  };
  let recovery: TreeRecoveryReport | null = null;

  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    if (disposed) return Promise.reject(new Error("User filesystem storage is disposed"));
    const result = queue.then(operation, operation);
    queue = result.catch(() => undefined);
    return result;
  }

  function remember(id: string, value: Handed) {
    handed.delete(id);
    handed.set(id, value);
    if (handed.size > HANDED_LIMIT) {
      const oldest = handed.keys().next().value;
      if (oldest !== undefined) handed.delete(oldest);
    }
  }

  // ── Reading streams ────────────────────────────────────────────────

  // A tree File dies when its file is rewritten, moved or removed. Small ones
  // are read into memory; a larger one is handed out as is, remembered here,
  // and copied by stabilize() before it leaves the store.
  const unstable = new WeakMap<Blob, Origin>();
  const stableCopies = new WeakMap<Blob, Blob>();
  /** A stable copy → the tree Blob it copies (the same content). */
  const copyOf = new WeakMap<Blob, Blob>();
  const same = (a: unknown, b: unknown) =>
    a === b || (a instanceof Blob && b !== undefined && copyOf.get(a) === b);

  async function presentBlob(file: Blob, size: number, type: string, origin: Origin) {
    if (size <= INLINE_BLOB_BYTES) return new Blob([await file.arrayBuffer()], { type });
    // OPFS fileHandle.getFile() returns a File (subclass of Blob). Slice to a
    // plain zero-copy Blob so transfer/storage codecs never see a File object;
    // fall back to copying bytes only on runtimes whose File.slice keeps File.
    const isFile = typeof File !== "undefined" && file instanceof File;
    let blob =
      isFile || (type && file.type !== type) ? file.slice(0, size, type || file.type) : file;
    if (typeof File !== "undefined" && blob instanceof File)
      blob = new Blob([await file.arrayBuffer()], { type: type || file.type });
    unstable.set(blob, origin);
    return blob;
  }

  async function stillReadable(blob: Blob, origin: Origin): Promise<boolean> {
    if (origin.at === "private") return (await tree.stat(origin.path)) !== null;
    const live = handed.get(origin.id);
    if (!live) return false;
    return live.main === blob || Object.values(live.forks).includes(blob);
  }

  /** Replaces unstable Blobs inside plain data; false when one died. */
  async function stabilizeValue(
    value: unknown,
    depth = 0,
  ): Promise<{ ok: boolean; value: unknown }> {
    if (value instanceof Blob) {
      const origin = unstable.get(value);
      if (!origin) return { ok: true, value };
      const known = stableCopies.get(value);
      if (known) return { ok: true, value: known };
      if (!(await stillReadable(value, origin))) return { ok: false, value };
      const copied = await new Response(value.stream()).blob();
      const copy = value.type ? copied.slice(0, copied.size, value.type) : copied;
      stableCopies.set(value, copy);
      copyOf.set(copy, value);
      dbg("stable copy", origin, value.size);
      return { ok: true, value: copy };
    }
    if (depth > 8 || value === null || typeof value !== "object") return { ok: true, value };
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      for (const item of value) {
        const next = await stabilizeValue(item, depth + 1);
        if (!next.ok) return next;
        out.push(next.value);
      }
      return { ok: true, value: out };
    }
    if (Object.getPrototypeOf(value) !== Object.prototype) return { ok: true, value };
    const out: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(value)) {
      const next = await stabilizeValue(field, depth + 1);
      if (!next.ok) return next;
      out[key] = next.value;
    }
    return { ok: true, value: out };
  }

  async function readMain(id: string, path: string, row: EntryRow | null, entry: TreeEntry) {
    const content = row?.content ?? "blob";
    if (content === "none") return undefined;
    const file = await tree.read(homePath(path));
    if (content === "text") return file.text();
    if (content === "data-url" && row)
      return `${row.contentType},${toBase64(new Uint8Array(await file.arrayBuffer()))}`;
    const type = row ? row.contentType : mimeForName(entry.name);
    return presentBlob(file, entry.size, type, { at: "live", id });
  }

  async function readForks(forks: Record<string, ForkRef>): Promise<Record<string, Blob>> {
    const out: Record<string, Blob> = {};
    for (const [name, ref] of Object.entries(forks)) {
      const file = await tree.read(ref.path);
      out[name] = await presentBlob(file, file.size, ref.type, { at: "private", path: ref.path });
    }
    return out;
  }

  async function streamsOf(loc: Located): Promise<Handed> {
    const gen = loc.row?.gen ?? 0;
    const fingerprint = fingerprintOf(loc.entry);
    const known = handed.get(loc.id);
    if (known && known.gen === gen && (known.fingerprint ?? fingerprint) === fingerprint) {
      known.fingerprint = fingerprint;
      return known;
    }
    const main = await readMain(loc.id, loc.path, loc.row, loc.entry);
    const value: Handed = {
      gen,
      fingerprint,
      size: loc.entry.size,
      liveBacked: main instanceof Blob && loc.entry.size > INLINE_BLOB_BYTES,
      main,
      composition: main instanceof Blob ? weak([main]) : [],
      forks: loc.row ? await readForks(loc.row.forks) : {},
    };
    remember(loc.id, value);
    return value;
  }

  function present(
    record: Record<string, unknown>,
    content: ContentKind,
    main: string | Blob | undefined,
  ) {
    if (content === "text" || content === "data-url") record.body = main;
    else if (content === "blob") record.blob = main;
    else if (content === "blobs") record.blobs = main instanceof Blob ? [main] : [];
  }

  async function recordOf(loc: Located): Promise<UserRecord> {
    const attrs = loc.row ? (cloneKeepingBlobs(loc.row.attrs) as Record<string, unknown>) : {};
    const modifiedAt = loc.row?.modifiedAt ?? loc.entry.modifiedAt;
    const base = {
      ...attrs,
      id: loc.id,
      parentId: loc.parentId,
      name: loc.name,
      modifiedAt,
    };
    if (loc.entry.kind === "directory")
      return { ...base, type: str(attrs.type) ?? "folder" } as UserRecord;
    const streams = await streamsOf(loc);
    const record: Record<string, unknown> = { ...base, type: str(attrs.type) ?? "file" };
    if (!loc.row) record.mime = mimeForName(loc.name);
    const content = loc.row?.content ?? "blob";
    present(record, content, streams.main);
    if (content === "blob" || content === "blobs") record.size = loc.entry.size;
    if (Object.keys(streams.forks).length) record.forks = { ...streams.forks };
    return record as UserRecord;
  }

  function rootRecord(row: EntryRow | null): UserRecord {
    return {
      ...(row ? (cloneKeepingBlobs(row.attrs) as Record<string, unknown>) : {}),
      id: USER_FS_ROOT_ID,
      parentId: null,
      name: "",
      type: "folder",
      modifiedAt: row?.modifiedAt ?? 0,
    } as UserRecord;
  }

  // ── Versions ──────────────────────────────────────────────────────

  function lightSnapshot(row: VersionMetaRow): UserRecord {
    const s = row.snapshot;
    return {
      ...(cloneKeepingBlobs(s.attrs) as Record<string, unknown>),
      id: s.id,
      parentId: s.parentId,
      name: s.name,
      type: str(s.attrs.type) ?? "file",
      modifiedAt: s.modifiedAt,
    } as UserRecord;
  }

  async function fullSnapshot(row: VersionMetaRow, entry: EntryRow | null): Promise<UserRecord> {
    const record = lightSnapshot(row) as Record<string, unknown>;
    const s = row.snapshot;
    let main: string | Blob | undefined;
    if (s.main?.at === "live") {
      const live = handed.get(row.recordId);
      if (live && entry && live.gen === s.main.gen) main = live.main;
      else if (entry && entry.gen === s.main.gen) {
        const loc = await locateRow(entry);
        if (!loc) throw new YoreError(`Version ${String(row.vid)} lost its file`, "EIO");
        main = (await streamsOf(loc)).main;
      } else throw new YoreError(`Version ${String(row.vid)} lost its bytes`, "EIO");
    } else if (s.main) {
      const file = await tree.read(s.main.path);
      if (s.content === "text") main = await file.text();
      else if (s.content === "data-url")
        main = `${s.contentType},${toBase64(new Uint8Array(await file.arrayBuffer()))}`;
      else
        main = await presentBlob(file, file.size, s.contentType, {
          at: "private",
          path: s.main.path,
        });
    }
    present(record, s.content, main);
    if (s.content === "blob" || s.content === "blobs") record.size = row.size;
    const forks = await readForks(s.forks);
    if (Object.keys(forks).length) record.forks = forks;
    return record as UserRecord;
  }

  async function locateRow(row: EntryRow): Promise<Located | null> {
    const path = await rowPath(row, new Map());
    if (path === null) return null;
    const entry = await tree.stat(homePath(path));
    if (!entry || entry.kind !== row.kind) return null;
    return { id: row.id, parentId: row.parentId, name: row.name, path, entry, row };
  }

  async function rowPath(row: EntryRow, seen: Map<string, string | null>): Promise<string | null> {
    if (row.id === USER_FS_ROOT_ID) return "";
    if (row.parentId === null) return null;
    const parent = await idPath(row.parentId, seen);
    return parent === null ? null : join(parent, row.name);
  }

  /** Where an id's item is in the tree now, or null. */
  async function idPath(id: string, seen: Map<string, string | null>): Promise<string | null> {
    if (id === USER_FS_ROOT_ID) return "";
    if (seen.has(id)) return seen.get(id) ?? null;
    seen.set(id, null);
    const row = await meta.transact("readonly", (tx) => tx.get("entries", id));
    let path: string | null = null;
    if (row) path = await rowPath(row, seen);
    else path = pathOfPathId(id);
    seen.set(id, path);
    return path;
  }

  // ── The operation overlay ─────────────────────────────────────────

  interface Overlay {
    tx: UserFsWriteTransaction;
    puts: Map<string, UserRecord>;
    deletes: Set<string>;
    versionPuts: Map<number, LedgerVersion>;
    versionDeletes: Set<number>;
    sessionPuts: Map<string, SessionRow>;
    sessionDeletes: Set<string>;
    statePuts: Map<string, RecordVersionState>;
    stateDeletes: Set<string>;
    base(id: string): Promise<Located | null>;
    baseRow(id: string): Promise<EntryRow | null>;
    baseVersions(recordId: string): Promise<VersionMetaRow[]>;
    saltOf(path: string): Promise<number>;
    close(): void;
  }

  function createOverlay(writable: boolean): Overlay {
    let active = true;
    const check = () => {
      if (!active) throw new UserFsTransactionInactiveError();
    };
    const rows = new Map<string, EntryRow | null>();
    const located = new Map<string, Located | null>();
    const stats = new Map<string, TreeEntry | null>();
    const paths = new Map<string, string | null>();
    const versionRows = new Map<number, VersionMetaRow | null>();
    const salts = new Map<string, number>();
    const versionsByRecord = new Map<string, VersionMetaRow[]>();
    const puts = new Map<string, UserRecord>();
    const deletes = new Set<string>();
    const versionPuts = new Map<number, LedgerVersion>();
    const versionDeletes = new Set<number>();
    const sessionPuts = new Map<string, SessionRow>();
    const sessionDeletes = new Set<string>();
    const statePuts = new Map<string, RecordVersionState>();
    const stateDeletes = new Set<string>();

    const read = <T>(fn: (tx: MetaTx) => Promise<T>) => meta.transact("readonly", fn);

    async function baseRow(id: string): Promise<EntryRow | null> {
      if (!rows.has(id)) rows.set(id, (await read((tx) => tx.get("entries", id))) ?? null);
      return rows.get(id) ?? null;
    }

    async function statPath(path: string): Promise<TreeEntry | null> {
      if (path === "") return ROOT_ENTRY;
      // Only a create at this very path matters to a stat.
      await inflight.get(homePath(path));
      // A change aimed at a half-made file retries its removal before it is
      // planned, so nothing is committed on top of it.
      if (writable && hidden.has(homePath(path)) && !(await retire(homePath(path))))
        throw unfinishedError(homePath(path));
      if (!stats.has(path)) stats.set(path, await tree.stat(homePath(path)));
      return stats.get(path) ?? null;
    }

    async function basePath(id: string): Promise<string | null> {
      if (!paths.has(id)) paths.set(id, await idPath(id, new Map(paths)));
      return paths.get(id) ?? null;
    }

    async function rowAt(parentId: string, name: string, kind: TreeEntry["kind"]) {
      const candidates = await read((tx) => tx.getAllBy("entries", "byLocation", [parentId, name]));
      const fitting = candidates.filter((row) => row.kind === kind);
      fitting.sort((a, b) => b.modifiedAt - a.modifiedAt);
      const row = fitting[0] ?? null;
      if (row) rows.set(row.id, row);
      return row;
    }

    async function saltOf(path: string): Promise<number> {
      let salt = salts.get(path);
      if (salt === undefined) {
        salt = (await read((tx) => tx.get("counters", saltKey(path))))?.value ?? 0;
        salts.set(path, salt);
      }
      return salt;
    }

    async function loadSalts(paths: readonly string[]) {
      const missing = paths.filter((path) => !salts.has(path));
      if (!missing.length) return;
      const values = await read((tx) =>
        Promise.all(missing.map((path) => tx.get("counters", saltKey(path)))),
      );
      missing.forEach((path, i) => salts.set(path, values[i]?.value ?? 0));
    }

    /** The id of the item at a tree path, walking down from the root. */
    async function idAtPath(path: string): Promise<string | null> {
      let id = USER_FS_ROOT_ID;
      let at = "";
      for (const segment of path.split("/").filter(Boolean)) {
        at = join(at, segment);
        const entry = await statPath(at);
        if (!entry) return null;
        id = (await rowAt(id, segment, entry.kind))?.id ?? pathId(at, await saltOf(at));
      }
      return id;
    }

    async function base(id: string): Promise<Located | null> {
      if (located.has(id)) return located.get(id) ?? null;
      let loc: Located | null = null;
      if (id === USER_FS_ROOT_ID) {
        loc = {
          id,
          parentId: null,
          name: "",
          path: "",
          entry: ROOT_ENTRY,
          row: await baseRow(id),
        };
      } else {
        const row = await baseRow(id);
        const path = await basePath(id);
        const entry = path === null ? null : await statPath(path);
        if (path !== null && entry && (!row || row.kind === entry.kind)) {
          const name = path.slice(path.lastIndexOf("/") + 1);
          const parentId = row ? row.parentId : await idAtPath(parentPathOf(path));
          // An unrowed id stands for its path only while no row claims it.
          const valid = row !== null || (await idAtPath(path)) === id;
          if (valid) loc = { id, parentId, name, path, entry, row };
        }
      }
      located.set(id, loc);
      return loc;
    }

    async function baseVersions(recordId: string): Promise<VersionMetaRow[]> {
      let known = versionsByRecord.get(recordId);
      if (!known) {
        known = await read((tx) => tx.getAllBy("versions", "byRecord", recordId));
        versionsByRecord.set(recordId, known);
        for (const row of known) versionRows.set(row.vid, row);
      }
      return known;
    }

    async function baseVersion(vid: number): Promise<VersionMetaRow | null> {
      if (!versionRows.has(vid))
        versionRows.set(vid, (await read((tx) => tx.get("versions", vid))) ?? null);
      return versionRows.get(vid) ?? null;
    }

    function movedAway(id: string, parentId: string | null, name: string) {
      if (deletes.has(id)) return true;
      const put = puts.get(id);
      return put !== undefined && (put.parentId !== parentId || put.name !== name);
    }

    async function getRecord(id: string): Promise<UserRecord | null> {
      check();
      if (deletes.has(id)) return null;
      const put = puts.get(id);
      if (put) return put;
      if (id === USER_FS_ROOT_ID) return rootRecord(await baseRow(id));
      const loc = await base(id);
      return loc ? recordOf(loc) : null;
    }

    async function getChild(parentId: string | null, name: string): Promise<UserRecord | null> {
      check();
      // No item is named "" (a doubled slash): never the folder itself.
      if (!name || name === "." || name === "..") return null;
      for (const put of puts.values())
        if (put.parentId === parentId && put.name === name) return put;
      if (parentId === null) return null;
      const parentPath = await basePath(parentId);
      if (parentPath === null || deletes.has(parentId)) return null;
      const path = join(parentPath, name);
      const entry = await statPath(path);
      if (!entry) return null;
      const row = await rowAt(parentId, name, entry.kind);
      const id = row?.id ?? pathId(path, await saltOf(path));
      if (movedAway(id, parentId, name)) return null;
      const loc: Located = { id, parentId, name, path, entry, row };
      located.set(id, loc);
      return recordOf(loc);
    }

    async function listChildren(parentId: string): Promise<UserRecord[]> {
      check();
      const out = new Map<string, UserRecord>();
      const parentPath = deletes.has(parentId) ? null : await basePath(parentId);
      const parentEntry = parentPath === null ? null : await statPath(parentPath);
      if (parentPath !== null && parentEntry?.kind === "directory") {
        await settled(homePath(parentPath));
        const [entries, childRows] = await Promise.all([
          tree.list(homePath(parentPath)),
          read((tx) => tx.getAllBy("entries", "byParent", parentId)),
        ]);
        const byName = new Map<string, EntryRow>();
        for (const row of childRows.sort((a, b) => a.modifiedAt - b.modifiedAt))
          byName.set(`${row.kind}:${row.name}`, row);
        const locs: Located[] = [];
        await loadSalts(
          entries
            .filter((entry) => !byName.has(`${entry.kind}:${entry.name}`))
            .map((entry) => join(parentPath, entry.name)),
        );
        for (const entry of entries) {
          const path = join(parentPath, entry.name);
          stats.set(path, entry);
          const row = byName.get(`${entry.kind}:${entry.name}`) ?? null;
          if (row) rows.set(row.id, row);
          const id = row?.id ?? pathId(path, salts.get(path) ?? 0);
          if (movedAway(id, parentId, entry.name)) continue;
          const loc: Located = { id, parentId, name: entry.name, path, entry, row };
          located.set(id, loc);
          locs.push(loc);
        }
        const records = await inParallel(locs, recordOf);
        for (const record of records) out.set(record.name, record);
      }
      for (const put of puts.values()) if (put.parentId === parentId) out.set(put.name, put);
      return [...out.values()];
    }

    async function getVersion(vid: number): Promise<LedgerVersion | undefined> {
      check();
      if (versionDeletes.has(vid)) return undefined;
      const put = versionPuts.get(vid);
      if (put) return put;
      const row = await baseVersion(vid);
      return row ? (toLedgerVersion(row) as LedgerVersion) : undefined;
    }

    function toLedgerVersion(row: VersionMetaRow): VersionRow {
      return {
        vid: row.vid,
        recordId: row.recordId,
        ts: row.ts,
        size: row.size,
        snapshot: lightSnapshot(row),
        session: row.session ?? null,
        reason: row.reason,
        label: row.label ?? null,
      };
    }

    async function versionsOf(recordId: string): Promise<VersionRow[]> {
      const out = new Map<number, VersionRow>();
      for (const row of await baseVersions(recordId))
        if (!versionDeletes.has(row.vid)) out.set(row.vid, toLedgerVersion(row));
      for (const put of versionPuts.values())
        if (put.recordId === recordId) out.set(put.vid, put as VersionRow);
      return [...out.values()];
    }

    async function sessionsOf(recordId: string): Promise<SessionRow[]> {
      const stored = await read((tx) => tx.getAllBy("sessions", "byRecord", recordId));
      const out = new Map<string, SessionRow>();
      for (const row of stored) if (!sessionDeletes.has(row.sid)) out.set(row.sid, row);
      for (const row of sessionPuts.values()) if (row.recordId === recordId) out.set(row.sid, row);
      return [...out.values()];
    }

    const guardWrite = () => {
      check();
      if (!writable) throw new Error("Readonly transaction");
    };

    const ledger: LedgerStore = {
      newId: createId,
      async getState(recordId) {
        check();
        if (stateDeletes.has(recordId)) return undefined;
        return (
          statePuts.get(recordId) ?? (await read((tx) => tx.get("states", recordId))) ?? undefined
        );
      },
      putState(state) {
        guardWrite();
        statePuts.set(state.recordId, state);
        stateDeletes.delete(state.recordId);
        return Promise.resolve();
      },
      addVersion(row) {
        guardWrite();
        const vid = nextVid++;
        versionPuts.set(vid, { ...row, vid });
        return Promise.resolve(vid);
      },
      getVersion,
      putVersion(row) {
        guardWrite();
        versionPuts.set(row.vid, row);
        versionDeletes.delete(row.vid);
        return Promise.resolve();
      },
      deleteVersion(vid) {
        guardWrite();
        versionPuts.delete(vid);
        versionDeletes.add(vid);
        return Promise.resolve();
      },
      async versionMeta(recordId): Promise<PruneRow[]> {
        check();
        return (await versionsOf(recordId)).map((v) => ({
          vid: v.vid,
          ts: v.ts,
          size: v.size,
          label: v.label ?? null,
          session: v.session ?? null,
        }));
      },
      async getSession(sid) {
        check();
        if (sessionDeletes.has(sid)) return undefined;
        return sessionPuts.get(sid) ?? (await read((tx) => tx.get("sessions", sid))) ?? undefined;
      },
      putSession(row) {
        guardWrite();
        sessionPuts.set(row.sid, row);
        sessionDeletes.delete(row.sid);
        return Promise.resolve();
      },
      deleteSession(sid) {
        guardWrite();
        sessionPuts.delete(sid);
        sessionDeletes.add(sid);
        return Promise.resolve();
      },
      async sessionsOf(recordId) {
        check();
        return sessionsOf(recordId);
      },
    };

    const tx: UserFsWriteTransaction = {
      ledger,
      async allRecordHeaders() {
        check();
        const out: Pick<UserRecord, "id" | "parentId" | "name" | "type" | "modifiedAt">[] = [];
        const walk = async (id: string) => {
          for (const child of await listChildren(id)) {
            out.push({
              id: child.id,
              parentId: child.parentId,
              name: child.name,
              type: child.type,
              modifiedAt: child.modifiedAt,
            });
            if (child.type === "folder") await walk(child.id);
          }
        };
        const root = await getRecord(USER_FS_ROOT_ID);
        if (root) {
          out.push({
            id: root.id,
            parentId: null,
            name: "",
            type: root.type,
            modifiedAt: root.modifiedAt,
          });
          await walk(USER_FS_ROOT_ID);
        }
        return out;
      },
      async allVersionIds() {
        check();
        const stored = await read((t) => t.getAll("versions"));
        const ids = new Set(stored.map((row) => row.vid));
        for (const vid of versionDeletes) ids.delete(vid);
        for (const vid of versionPuts.keys()) ids.add(vid);
        return [...ids].sort((a, b) => a - b);
      },
      async allVersionStates() {
        check();
        const stored = await read((t) => t.getAll("states"));
        const out = new Map(stored.map((row) => [row.recordId, row]));
        for (const id of stateDeletes) out.delete(id);
        for (const [id, row] of statePuts) out.set(id, row);
        return [...out.values()];
      },
      async allSessions() {
        check();
        const stored = await read((t) => t.getAll("sessions"));
        const out = new Map(stored.map((row) => [row.sid, row]));
        for (const sid of sessionDeletes) out.delete(sid);
        for (const [sid, row] of sessionPuts) out.set(sid, row);
        return [...out.values()];
      },
      getRecord,
      getChild,
      listChildren,
      async getVersion(vid) {
        return ((await getVersion(vid)) as VersionRow | undefined) ?? null;
      },
      async listVersions(recordId) {
        check();
        return versionsOf(recordId);
      },
      async versionSizes() {
        check();
        const rows = new Map<number, Pick<LedgerVersion, "vid" | "recordId" | "size" | "label">>();
        for (const row of await read((t) => t.getAll("versions"))) rows.set(row.vid, row);
        for (const vid of versionDeletes) rows.delete(vid);
        for (const [vid, row] of versionPuts) rows.set(vid, row);
        return [...rows.values()].map(({ vid, recordId, size, label }) => ({
          recordId,
          named: !!label,
          parts: [{ hash: `version ${String(vid)}`, bytes: size }],
        }));
      },
      putRecord(record) {
        guardWrite();
        puts.set(record.id, record);
        deletes.delete(record.id);
        return Promise.resolve(record);
      },
      deleteRecord(id) {
        guardWrite();
        puts.delete(id);
        deletes.add(id);
        return Promise.resolve();
      },
      addVersionSnapshot(input) {
        return ledger.addVersion(input as Omit<LedgerVersion, "vid">);
      },
      deleteVersion(vid) {
        return ledger.deleteVersion(vid);
      },
      async purgeVersions(recordId) {
        guardWrite();
        for (const v of await versionsOf(recordId)) await ledger.deleteVersion(v.vid);
        for (const s of await sessionsOf(recordId)) await ledger.deleteSession(s.sid);
        statePuts.delete(recordId);
        stateDeletes.add(recordId);
      },
    };

    return {
      tx,
      puts,
      deletes,
      versionPuts,
      versionDeletes,
      sessionPuts,
      sessionDeletes,
      statePuts,
      stateDeletes,
      base,
      baseRow,
      baseVersions,
      saltOf,
      close() {
        active = false;
      },
    };
  }

  // ── Planning a commit ─────────────────────────────────────────────

  interface Stage {
    path: string;
    blob: Blob;
  }

  interface Plan {
    opId: string;
    stages: Stage[];
    steps: TreeStep[];
    writes: MetaWrites;
    /** Set when the plan is one live write (or append) and metadata. */
    direct: { path: string; blob: Blob; append: boolean } | null;
    /** Set when the plan only creates one file or folder: its row commits
     *  first, then the item appears. A crash between leaves a row with no
     *  file, which nothing shows. */
    create: { id: string; path: string; blob: Blob | null } | null;
    /** Stage paths of adopted files this plan publishes. */
    adoptedStages: string[];
    attempt: string | undefined;
    /** Cache updates once everything committed. */
    after: Array<() => Promise<void>>;
    needsIntent: boolean;
  }

  /** Final tree path of an id after the overlay's moves. */
  async function finalPath(overlay: Overlay, id: string, depth = 0): Promise<string | null> {
    if (id === USER_FS_ROOT_ID) return "";
    if (depth > 256) throw new Error("Folder cycle");
    const put = overlay.puts.get(id);
    if (put) {
      if (put.parentId === null) return null;
      const parent = await finalPath(overlay, put.parentId, depth + 1);
      return parent === null ? null : join(parent, put.name);
    }
    return (await overlay.base(id))?.path ?? null;
  }

  function streamRefsOf(row: VersionMetaRow): string[] {
    const out: string[] = [];
    if (row.snapshot.main?.at === "private") out.push(row.snapshot.main.path);
    for (const fork of Object.values(row.snapshot.forks)) out.push(fork.path);
    return out;
  }

  async function plan(overlay: Overlay): Promise<Plan> {
    const opId = createId();
    const stageRoot = `${STAGE_DIR}/${encodeName(opId)}`;
    const stages: Stage[] = [];
    const writes = emptyWrites();
    const rotations: TreeStep[] = [];
    const removals: TreeStep[] = [];
    const mkdirs: TreeStep[] = [];
    const moves: TreeStep[] = [];
    const installs: TreeStep[] = [];
    const collect: TreeStep[] = [];
    const after: Array<() => Promise<void>> = [];
    const privateDirs = new Set<string>();
    let liveWrites = 0;
    let coupled = false;
    const directs: NonNullable<Plan["direct"]>[] = [];
    const adoptedStages: string[] = [];
    let attempt: string | undefined;
    const creates: NonNullable<Plan["create"]>[] = [];
    /** An item leaving `path` takes its path id with it. */
    const vacated = new Set<string>();
    const vacate = async (path: string, id: string) => {
      if (vacated.has(path)) return;
      const salt = await overlay.saltOf(path);
      if (id !== pathId(path, salt)) return;
      vacated.add(path);
      writes.counters.push({ name: saltKey(path), value: salt + 1 });
    };
    const vacateTree = async (dirId: string, path: string) => {
      const [entries, childRows] = await Promise.all([
        tree.list(homePath(path)),
        meta.transact("readonly", (tx) => tx.getAllBy("entries", "byParent", dirId)),
      ]);
      const byName = new Map(childRows.map((row) => [`${row.kind}:${row.name}`, row]));
      for (const entry of entries) {
        const childPath = join(path, entry.name);
        const row = byName.get(`${entry.kind}:${entry.name}`);
        const id = row?.id ?? pathId(childPath, await overlay.saltOf(childPath));
        await vacate(childPath, id);
        if (entry.kind === "directory") await vacateTree(id, childPath);
      }
    };
    const stage = (blob: Blob) => {
      const path = `${stageRoot}/${String(stages.length)}`;
      stages.push({ path, blob });
      return path;
    };
    const ensurePrivate = (dir: string) => {
      const parts = dir.split("/");
      for (let i = 2; i <= parts.length; i++) privateDirs.add(parts.slice(0, i).join("/"));
    };

    // Version rows as they will be after this operation, per record.
    const finalVersions = new Map<string, Map<number, VersionMetaRow>>();
    const touchedRecords = new Set<string>();
    for (const put of overlay.versionPuts.values()) touchedRecords.add(put.recordId);
    const baseVersionRows = new Map<number, VersionMetaRow>();
    for (const id of [...overlay.puts.keys(), ...overlay.deletes, ...touchedRecords]) {
      for (const row of await overlay.baseVersions(id)) baseVersionRows.set(row.vid, row);
    }
    for (const vid of overlay.versionDeletes) {
      if (baseVersionRows.has(vid)) continue;
      // A deleted row of a record this operation did not otherwise touch.
      const row = await meta.transact("readonly", (tx) => tx.get("versions", vid));
      if (row) {
        baseVersionRows.set(row.vid, row);
        for (const sibling of await overlay.baseVersions(row.recordId))
          baseVersionRows.set(sibling.vid, sibling);
      }
    }
    for (const row of baseVersionRows.values()) {
      if (overlay.versionDeletes.has(row.vid)) continue;
      let rows = finalVersions.get(row.recordId);
      if (!rows) finalVersions.set(row.recordId, (rows = new Map<number, VersionMetaRow>()));
      rows.set(row.vid, row);
    }

    // New and changed version rows.
    for (const version of overlay.versionPuts.values()) {
      const stored = baseVersionRows.get(version.vid);
      let row: VersionMetaRow;
      if (stored) {
        // Versions are immutable; a put of an existing one changes its labels.
        row = {
          ...stored,
          ts: version.ts,
          size: version.size,
          session: version.session ?? null,
          reason: version.reason,
          label: version.label ?? null,
        };
      } else {
        const snapshot = version.snapshot as UserRecord;
        const loc = await overlay.base(version.recordId);
        const live = loc ? handed.get(loc.id) : undefined;
        const source = mainSourceOf(snapshot as Record<string, unknown>);
        const liveContent = loc?.row?.content ?? "blob";
        const presentedLive =
          live &&
          loc &&
          live.gen === (loc.row?.gen ?? 0) &&
          source.content === liveContent &&
          (source.content === "none" ||
            (source.content === "text" || source.content === "data-url"
              ? snapshot.body === live.main
              : source.parts.length === 1 && same(source.parts[0], live.main)));
        let main: StreamRef | null = null;
        if (source.blob && presentedLive) main = { at: "live", gen: loc.row?.gen ?? 0 };
        else if (source.blob) {
          const target = `${HISTORY_DIR}/v${String(version.vid)}/main`;
          ensurePrivate(parentPathOf(target));
          installs.push({ op: "move", from: stage(source.blob), to: target });
          main = { at: "private", path: target };
          coupled = true;
        }
        const forks: Record<string, ForkRef> = {};
        const snapshotForks = (snapshot.forks ?? {}) as Record<string, unknown>;
        let k = 0;
        for (const [name, value] of Object.entries(snapshotForks)) {
          if (!(value instanceof Blob)) continue;
          const liveRef = loc?.row?.forks[name];
          if (liveRef && same(value, live?.forks[name])) forks[name] = liveRef;
          else {
            const target = `${HISTORY_DIR}/v${String(version.vid)}/fork-${String(k++)}`;
            ensurePrivate(parentPathOf(target));
            installs.push({ op: "move", from: stage(value), to: target });
            forks[name] = { path: target, type: value.type };
            coupled = true;
          }
        }
        row = {
          vid: version.vid,
          recordId: version.recordId,
          ts: version.ts,
          size: version.size,
          session: version.session ?? null,
          reason: version.reason,
          label: version.label ?? null,
          snapshot: {
            id: snapshot.id,
            parentId: snapshot.parentId,
            name: snapshot.name,
            modifiedAt: snapshot.modifiedAt,
            attrs: attrsOf({ ...snapshot, type: snapshot.type }),
            content: source.content,
            contentType: source.contentType,
            main,
            forks,
          },
        };
        coupled = true;
      }
      let rows = finalVersions.get(row.recordId);
      if (!rows) finalVersions.set(row.recordId, (rows = new Map<number, VersionMetaRow>()));
      rows.set(row.vid, row);
      writes.putVersions.push(row);
    }
    writes.deleteVersions.push(...overlay.versionDeletes);
    if (overlay.versionDeletes.size) coupled = true;

    // History, sessions and burst state promise identity: an unrowed file
    // they name gets its row now, under the id it was handed out with.
    const promised = new Set<string>([
      ...[...overlay.versionPuts.values()].map((v) => v.recordId),
      ...[...overlay.sessionPuts.values()].map((row) => row.recordId),
      ...overlay.statePuts.keys(),
    ]);
    for (const id of promised) {
      if (overlay.puts.has(id) || overlay.deletes.has(id)) continue;
      const loc = await overlay.base(id);
      if (!loc || loc.row || id === USER_FS_ROOT_ID) continue;
      writes.putEntries.push(unrowedEntry(loc.id, loc.parentId, loc.entry));
    }

    // Deleted items, with every descendant row a folder carried. A file
    // whose path this operation fills again (rename-over) is moved aside
    // into the stage rather than removed, so replaying the step can never
    // remove its replacement.
    const reoccupied = new Set<string>();
    for (const put of overlay.puts.values()) {
      const path = await finalPath(overlay, put.id);
      if (path !== null) reoccupied.add(path);
    }
    let displaced = 0;
    const deletedIds = new Set<string>();
    /** Records whose history folder holds bytes a reader still needs. */
    const keptForPins = new Set<string>();
    for (const id of overlay.deletes) {
      const loc = await overlay.base(id);
      if (!loc || id === USER_FS_ROOT_ID) continue;
      const deletedGen = loc.row?.gen ?? 0;
      const pinnedDeleted = loc.entry.kind === "file" ? livePin(id, deletedGen) : undefined;
      if (pinnedDeleted) {
        const kept = `${HISTORY_DIR}/r${encodeName(id)}/${String(deletedGen)}`;
        ensurePrivate(parentPathOf(kept));
        rotations.push({ op: "rotate", from: homePath(loc.path), to: kept });
        keptForPins.add(id);
        after.push(() => {
          pinnedDeleted.path = kept;
          return Promise.resolve();
        });
      } else if (reoccupied.has(loc.path) && loc.entry.kind === "file") {
        removals.push({ op: "mkdir", path: stageRoot });
        removals.push({
          op: "rotate",
          from: homePath(loc.path),
          to: `${stageRoot}/displaced-${String(displaced++)}`,
        });
      } else {
        if (loc.entry.kind === "directory") await retireUnder(loc.path);
        removals.push({
          op: "remove",
          path: homePath(loc.path),
          recursive: loc.entry.kind === "directory",
          kind: loc.entry.kind,
        });
      }
      liveWrites += 1;
      coupled = true;
      if (loc.row) writes.deleteEntries.push(id);
      deletedIds.add(id);
      await vacate(loc.path, id);
      if (loc.entry.kind === "directory") {
        await vacateTree(id, loc.path);
        // Pinned files inside move aside before the folder goes.
        for (const [pinId, gens] of pins) {
          const at = await overlay.base(pinId);
          if (!at || !at.path.startsWith(`${loc.path}/`)) continue;
          const gen = at.row?.gen ?? 0;
          const pin = gens.get(gen);
          if (!pin || pin.path !== null) continue;
          const kept = `${HISTORY_DIR}/r${encodeName(pinId)}/${String(gen)}`;
          ensurePrivate(parentPathOf(kept));
          rotations.push({ op: "rotate", from: homePath(at.path), to: kept });
          keptForPins.add(pinId);
          after.push(() => {
            pin.path = kept;
            return Promise.resolve();
          });
        }
      }
      if (loc.entry.kind === "directory") {
        const queue = [id];
        while (queue.length) {
          const parent = queue.pop() as string;
          const children = await meta.transact("readonly", (tx) =>
            tx.getAllBy("entries", "byParent", parent),
          );
          for (const child of children) {
            if (overlay.puts.has(child.id)) continue;
            writes.deleteEntries.push(child.id);
            deletedIds.add(child.id);
            queue.push(child.id);
            for (const row of await overlay.baseVersions(child.id))
              writes.deleteVersions.push(row.vid);
            for (const session of await meta.transact("readonly", (tx) =>
              tx.getAllBy("sessions", "byRecord", child.id),
            ))
              writes.deleteSessions.push(session.sid);
            writes.deleteStates.push(child.id);
          }
        }
      }
      after.push(() => {
        handed.delete(id);
        return Promise.resolve();
      });
    }

    // Puts: creates, moves, content and attribute changes.
    const puts = [...overlay.puts.values()];
    const depthOf = async (record: UserRecord) =>
      ((await finalPath(overlay, record.id)) ?? "").split("/").length;
    const depths = new Map<string, number>();
    for (const put of puts) depths.set(put.id, await depthOf(put));
    puts.sort((a, b) => (depths.get(a.id) ?? 0) - (depths.get(b.id) ?? 0));

    for (const put of puts) {
      const loc = await overlay.base(put.id);
      const record = put as Record<string, unknown>;
      if (put.id === USER_FS_ROOT_ID) {
        writes.putEntries.push({
          id: USER_FS_ROOT_ID,
          parentId: null,
          name: "",
          kind: "directory",
          attrs: attrsOf(record),
          modifiedAt: put.modifiedAt,
          content: "none",
          contentType: "",
          gen: 0,
          forks: {},
        });
        continue;
      }
      const target = await finalPath(overlay, put.id);
      if (target === null) throw new YoreError(`ENOENT: parent of ${put.name}`, "ENOENT");
      const kind: TreeEntry["kind"] = put.type === "folder" ? "directory" : "file";
      const priorRow = loc?.row ?? null;
      const attrs = attrsOf(record);
      const live = loc ? handed.get(loc.id) : undefined;
      const replacingKind = loc !== null && loc.entry.kind !== kind;
      if (replacingKind) {
        if (loc.entry.kind === "directory") await retireUnder(loc.path);
        removals.push({
          op: "remove",
          path: homePath(loc.path),
          recursive: loc.entry.kind === "directory",
          kind: loc.entry.kind,
        });
        coupled = true;
      }
      const existing = replacingKind ? null : loc;
      const moved = existing !== null && existing.path !== target;

      if (kind === "directory") {
        if (!existing) {
          creates.push({ id: put.id, path: homePath(target), blob: null });
          liveWrites += 1;
        } else if (moved) {
          coupled = true;
          await planDirectoryMove(overlay, existing, target, mkdirs, moves, writes, vacate);
          await vacate(existing.path, existing.id);
          after.push(() => {
            // Moving a folder moved its files: their live Blobs are gone.
            for (const [id, value] of handed) if (value.liveBacked) handed.delete(id);
            return Promise.resolve();
          });
        }
        writes.putEntries.push({
          id: put.id,
          parentId: put.parentId,
          name: put.name,
          kind,
          attrs,
          modifiedAt: put.modifiedAt,
          content: "none",
          contentType: "",
          gen: 0,
          forks: {},
        });
        continue;
      }

      const source = mainSourceOf(record);
      const gen = priorRow?.gen ?? 0;
      const unchanged =
        existing !== null &&
        live !== undefined &&
        live.gen === gen &&
        source.content === (priorRow?.content ?? "blob") &&
        (source.content === "none" ||
          (source.content === "text" || source.content === "data-url"
            ? record.body === live.main
            : source.parts.length === 1 && same(source.parts[0], live.main)));
      const priorContent = priorRow?.content ?? "blob";
      const tail =
        existing !== null &&
        live !== undefined &&
        live.gen === gen &&
        source.content === "blobs" &&
        (priorContent === "blob" || priorContent === "blobs")
          ? appendTail(source.parts, live, same)
          : null;
      const appendable = tail !== null;
      const extra = tail ?? [];
      // History rows that hold the live generation keep it: move the file
      // to a private name before its replacement lands.
      const holders = [...(finalVersions.get(put.id)?.values() ?? [])].filter(
        (row) => row.snapshot.main?.at === "live" && row.snapshot.main.gen === gen,
      );
      const newGen = unchanged ? gen : gen + 1;

      if (moved) {
        coupled = true;
        moves.push({ op: "move", from: homePath(existing.path), to: homePath(target) });
        await vacate(existing.path, existing.id);
      }
      let rotatedTo: string | null = null;
      const pinned = existing ? livePin(put.id, gen) : undefined;
      if (!unchanged && existing && (holders.length || pinned)) {
        rotatedTo = `${HISTORY_DIR}/r${encodeName(put.id)}/${String(gen)}`;
        ensurePrivate(parentPathOf(rotatedTo));
        rotations.push({ op: "rotate", from: homePath(existing.path), to: rotatedTo });
        coupled = true;
        if (pinned) {
          const kept = rotatedTo;
          after.push(() => {
            pinned.path = kept;
            return Promise.resolve();
          });
        }
        for (const holder of holders) {
          const updated: VersionMetaRow = {
            ...holder,
            snapshot: { ...holder.snapshot, main: { at: "private", path: rotatedTo } },
          };
          finalVersions.get(put.id)?.set(holder.vid, updated);
          const index = writes.putVersions.findIndex((row) => row.vid === holder.vid);
          if (index >= 0) writes.putVersions[index] = updated;
          else writes.putVersions.push(updated);
        }
      }

      let installed: { blob: Blob; inline: Blob | string | undefined; parts: Blob[] } | null = null;
      const adopted = source.blob ? prestaged.get(source.blob) : undefined;
      if (adopted && adopted.replaces !== undefined) {
        // Compare and set: publish only over the install the caller expects
        // (by its digest), and with null only where nothing is there at all
        // (a user's file or folder that appeared meanwhile wins).
        const expected =
          adopted.replaces === null
            ? loc === null
            : existing?.row != null && str(existing.row.attrs.sha256) === adopted.replaces;
        if (!expected)
          throw new YoreError(
            `${put.name} changed since this install began; it was not replaced`,
            "EEXIST",
          );
      }
      if (adopted && (!existing || !unchanged)) {
        // Someone else's verified file, already in the stage: publish it by
        // moving it into place.
        liveWrites += 1;
        installs.push({ op: "move", from: adopted.path, to: homePath(target) });
        adoptedStages.push(adopted.path);
        attempt = adopted.attempt;
        installed = { blob: source.blob as Blob, inline: undefined, parts: source.parts.slice() };
        coupled = true;
      } else if (!existing || !unchanged) {
        const blob = source.blob ?? new Blob([]);
        liveWrites += 1;
        if (appendable && !rotatedTo && !moved) {
          const tail = new Blob(extra);
          directs.push({ path: homePath(target), blob: tail, append: true });
          installed = { blob: tail, inline: undefined, parts: source.parts.slice() };
        } else if (existing && !rotatedTo && !moved) {
          directs.push({ path: homePath(target), blob, append: false });
          installed = { blob, inline: source.presented, parts: source.parts.slice() };
        } else if (!existing) {
          creates.push({ id: put.id, path: homePath(target), blob });
          installed = { blob, inline: source.presented, parts: source.parts.slice() };
        } else {
          installs.push({ op: "move", from: stage(blob), to: homePath(target) });
          installed = { blob, inline: source.presented, parts: source.parts.slice() };
          coupled = true;
        }
      }

      // Forks: immutable private files, one per installed value.
      const forks: Record<string, ForkRef> = {};
      const nextForks = (record.forks ?? {}) as Record<string, unknown>;
      let forksChanged = false;
      let k = 0;
      for (const [name, value] of Object.entries(nextForks)) {
        if (!(value instanceof Blob)) continue;
        const prior = priorRow?.forks[name];
        if (prior && same(value, live?.forks[name])) {
          forks[name] = prior;
          continue;
        }
        const path = `${FORKS_DIR}/${encodeName(put.id)}/${encodeName(opId)}-${String(k++)}`;
        ensurePrivate(parentPathOf(path));
        installs.push({ op: "move", from: stage(value), to: path });
        forks[name] = { path, type: value.type };
        forksChanged = true;
      }
      for (const name of Object.keys(priorRow?.forks ?? {})) if (!forks[name]) forksChanged = true;
      if (forksChanged) coupled = true;
      if (!priorRow || !sameAttrs(priorRow.attrs, attrs)) {
        if (installed && existing) coupled = true;
      }
      // Bytes read back under the row's kind: a save that changes the kind
      // must publish both together.
      const priorType = priorRow ? priorRow.contentType : mimeForName(put.name);
      const family = (kind: ContentKind) => (kind === "blobs" ? "blob" : kind);
      if (
        installed &&
        existing &&
        (family(priorContent) !== family(source.content) || priorType !== source.contentType)
      )
        coupled = true;

      const row: EntryRow = {
        id: put.id,
        parentId: put.parentId,
        name: put.name,
        kind,
        attrs,
        modifiedAt: put.modifiedAt,
        content: source.content,
        contentType: source.contentType,
        gen: newGen,
        forks,
      };
      writes.putEntries.push(row);
      const id = put.id;
      const forkValues = Object.fromEntries(
        Object.entries(nextForks).filter(
          (entry): entry is [string, Blob] => entry[1] instanceof Blob,
        ),
      );
      after.push(async () => {
        // No stat: the generation names what this owner just wrote.
        if (unchanged) {
          if (moved && live.liveBacked) handed.delete(id);
          else remember(id, { ...live, fingerprint: null, forks: forkValues });
          return;
        }
        let main: string | Blob | undefined = installed?.inline;
        let size = installed && !appendable ? installed.blob.size : -1;
        if (main === undefined && source.content !== "none") {
          const file = await tree.read(homePath(target));
          size = file.size;
          main = await presentBlob(file, size, source.contentType, { at: "live", id });
        }
        if (size < 0) size = (await tree.read(homePath(target))).size;
        remember(id, {
          gen: newGen,
          fingerprint: null,
          size,
          liveBacked: main instanceof Blob && size > INLINE_BLOB_BYTES,
          main,
          composition: weak(
            appendable || source.content === "blobs"
              ? (installed?.parts ?? [])
              : main instanceof Blob
                ? [main]
                : [],
          ),
          forks: forkValues,
        });
      });
    }

    // Sessions and burst state.
    writes.putSessions.push(...overlay.sessionPuts.values());
    writes.deleteSessions.push(...overlay.sessionDeletes);
    writes.putStates.push(...overlay.statePuts.values());
    writes.deleteStates.push(...overlay.stateDeletes);
    writes.counters.push({ name: "vid", value: nextVid });

    // Private files nothing references any more.
    const priorRefs = new Map<string, Set<string>>();
    const addRef = (map: Map<string, Set<string>>, id: string, path: string) => {
      let set = map.get(id);
      if (!set) map.set(id, (set = new Set()));
      set.add(path);
    };
    for (const row of baseVersionRows.values())
      for (const path of streamRefsOf(row)) addRef(priorRefs, row.recordId, path);
    for (const id of [...overlay.puts.keys(), ...overlay.deletes]) {
      const row = await overlay.baseRow(id);
      for (const fork of Object.values(row?.forks ?? {})) addRef(priorRefs, id, fork.path);
    }
    for (const id of deletedIds) {
      if (!overlay.deletes.has(id) && !keptForPins.has(id)) {
        const row = await overlay.baseRow(id);
        for (const fork of Object.values(row?.forks ?? {})) addRef(priorRefs, id, fork.path);
        collect.push({
          op: "remove",
          path: `${HISTORY_DIR}/r${encodeName(id)}`,
          recursive: true,
        });
        collect.push({ op: "remove", path: `${FORKS_DIR}/${encodeName(id)}`, recursive: true });
      }
    }
    const finalRefs = new Map<string, Set<string>>();
    for (const [recordId, rows] of finalVersions) {
      if (deletedIds.has(recordId)) continue;
      for (const row of rows.values())
        for (const path of streamRefsOf(row)) addRef(finalRefs, recordId, path);
    }
    for (const row of writes.putEntries)
      for (const fork of Object.values(row.forks)) addRef(finalRefs, row.id, fork.path);
    for (const [recordId, paths] of priorRefs) {
      const keep = finalRefs.get(recordId);
      for (const path of paths)
        if (!keep?.has(path)) collect.push({ op: "remove", path, recursive: false });
    }
    for (const vid of [...overlay.versionDeletes, ...writes.deleteVersions])
      collect.push({ op: "remove", path: `${HISTORY_DIR}/v${String(vid)}`, recursive: true });
    if (collect.length) coupled = true;

    const privateMkdirs: TreeStep[] = [...privateDirs]
      .sort((a, b) => a.split("/").length - b.split("/").length)
      .map((path) => ({ op: "mkdir", path }));
    const needsIntent = coupled || liveWrites > 1 || directs.length > 1;
    let direct: Plan["direct"] = null;
    let create: Plan["create"] = null;
    if (needsIntent) {
      // A coupled operation stages its bytes like any other.
      for (const pending of directs) {
        const blob = pending.append
          ? new Blob([await tree.read(pending.path), pending.blob])
          : pending.blob;
        installs.push({ op: "move", from: stage(blob), to: pending.path });
      }
      for (const made of creates) {
        if (made.blob) installs.push({ op: "move", from: stage(made.blob), to: made.path });
        else mkdirs.push({ op: "mkdir", path: made.path });
      }
    } else {
      direct = directs[0] ?? null;
      create = creates[0] ?? null;
    }
    return {
      opId,
      stages,
      steps: [
        ...privateMkdirs,
        ...rotations,
        ...removals,
        ...mkdirs,
        ...moves,
        ...installs,
        ...collect,
      ],
      writes,
      direct,
      create,
      after,
      needsIntent,
      adoptedStages,
      attempt,
    };
  }

  async function planDirectoryMove(
    overlay: Overlay,
    loc: Located,
    target: string,
    mkdirs: TreeStep[],
    moves: TreeStep[],
    writes: MetaWrites,
    vacate: (path: string, id: string) => Promise<void>,
  ) {
    await retireUnder(loc.path);
    // Unrowed descendants keep their path ids: store them before the move.
    const persist = async (dirId: string, path: string) => {
      const [entries, rows] = await Promise.all([
        tree.list(homePath(path)),
        meta.transact("readonly", (tx) => tx.getAllBy("entries", "byParent", dirId)),
      ]);
      const byName = new Map(rows.map((row) => [`${row.kind}:${row.name}`, row]));
      for (const entry of entries) {
        const childPath = join(path, entry.name);
        const row = byName.get(`${entry.kind}:${entry.name}`);
        const id = row?.id ?? pathId(childPath, await overlay.saltOf(childPath));
        if (overlay.puts.has(id) || overlay.deletes.has(id)) continue;
        if (!row) writes.putEntries.push(unrowedEntry(id, dirId, entry));
        await vacate(childPath, id);
        if (entry.kind === "directory") await persist(id, childPath);
      }
    };
    await persist(loc.id, loc.path);
    if (tree.moveDirectory) {
      moves.push({ op: "move", from: homePath(loc.path), to: homePath(target) });
      return;
    }
    const walk = async (from: string, to: string) => {
      mkdirs.push({ op: "mkdir", path: homePath(to) });
      for (const entry of await tree.list(homePath(from))) {
        const a = join(from, entry.name);
        const b = join(to, entry.name);
        if (entry.kind === "directory") await walk(a, b);
        else moves.push({ op: "move", from: homePath(a), to: homePath(b) });
      }
    };
    await walk(loc.path, target);
    // The old folder goes once its files have moved.
    moves.push({ op: "remove", path: homePath(loc.path), recursive: true, kind: "directory" });
  }

  // ── Applying ──────────────────────────────────────────────────────

  async function applyStep(step: TreeStep) {
    if (step.op === "move" || step.op === "rotate") {
      await settled(step.from);
      await settled(step.to);
    } else await settled(step.path);
    switch (step.op) {
      case "mkdir":
        await tree.mkdir(step.path);
        return;
      case "remove": {
        if (step.kind) {
          const entry = await tree.stat(step.path);
          if (!entry || entry.kind !== step.kind) return;
        }
        await tree.remove(step.path, { recursive: step.recursive });
        return;
      }
      case "rotate": {
        if (await tree.stat(step.to)) return;
        if (!(await tree.stat(step.from)))
          throw new Error(`Missing file to keep in history: ${step.from}`);
        await tree.move(step.from, step.to);
        return;
      }
      case "move": {
        const from = await tree.stat(step.from);
        if (from) {
          if (tree.moveDirectory && from.kind === "directory")
            await tree.moveDirectory(step.from, step.to);
          else await tree.move(step.from, step.to);
          return;
        }
        if (await tree.stat(step.to)) return;
        throw new Error(`Missing staged file: ${step.from}`);
      }
    }
  }

  async function commitWrites(
    writes: MetaWrites,
    intentId: string | null,
    creating: { put?: CreatingRow; remove?: string } = {},
  ) {
    await meta.transact("readwrite", async (tx) => {
      for (const id of writes.deleteEntries) await tx.delete("entries", id);
      for (const row of writes.putEntries) await tx.put("entries", row);
      for (const vid of writes.deleteVersions) await tx.delete("versions", vid);
      for (const row of writes.putVersions) await tx.put("versions", row);
      for (const sid of writes.deleteSessions) await tx.delete("sessions", sid);
      for (const row of writes.putSessions) await tx.put("sessions", row);
      for (const id of writes.deleteStates) await tx.delete("states", id);
      for (const row of writes.putStates) await tx.put("states", row);
      for (const row of writes.counters) {
        const prior = await tx.get("counters", row.name);
        if (!prior || prior.value < row.value) await tx.put("counters", row);
      }
      if (intentId) await tx.delete("intents", intentId);
      if (creating.put) await tx.put("creating", creating.put);
      if (creating.remove !== undefined) await tx.delete("creating", creating.remove);
    });
  }

  /** The stage folders an intent's files are in. */
  function stageDirsOf(intent: IntentRow): Set<string> {
    const dirs = new Set([encodeName(intent.opId)]);
    for (const path of intent.staged)
      if (path.startsWith(`${STAGE_DIR}/`))
        dirs.add(path.slice(STAGE_DIR.length + 1).split("/")[0] ?? "");
    dirs.delete("");
    return dirs;
  }

  async function finishIntent(intent: IntentRow) {
    for (const step of intent.steps) await applyStep(step);
    await commitWrites(intent.writes, intent.opId);
    for (const dir of stageDirsOf(intent))
      await tree.remove(`${STAGE_DIR}/${dir}`, { recursive: true }).catch(() => undefined);
  }

  /** Cache updates after a commit. The commit stands whatever happens here:
   *  a failed refresh only drops what the cache knew. */
  async function refresh(updates: ReadonlyArray<() => Promise<void>>) {
    for (const update of updates) {
      try {
        await update();
      } catch (error) {
        dbg("cache refresh failed", error);
        handed.clear();
      }
    }
  }

  // Creates whose bytes have landed delete their markers together: creates
  // running at once (a folder copy) share one transaction. A batch takes the
  // ids that arrive while the batch before it commits; each create is
  // acknowledged once the transaction holding its own id has committed.
  let markerBatch: { ids: string[]; done: Promise<void> } | null = null;
  let markerTail: Promise<void> = Promise.resolve();
  function clearCreating(id: string): Promise<void> {
    if (!markerBatch) {
      const ids: string[] = [];
      const done = markerTail.then(() => {
        markerBatch = null;
        return meta.transact("readwrite", async (tx) => {
          for (const each of ids) await tx.delete("creating", each);
        });
      });
      markerBatch = { ids, done };
      markerTail = done.catch(() => undefined);
    }
    markerBatch.ids.push(id);
    return markerBatch.done;
  }

  /** Commits the overlay. A create may return the write still in flight,
   *  for the caller to await after the queue moves on. */
  async function commit(overlay: Overlay): Promise<{ writing: Promise<void> } | null> {
    const p = await plan(overlay);
    dbg("commit", p.opId, p.needsIntent ? "intent" : p.direct ? "direct" : "metadata", {
      steps: p.steps.length,
      stages: p.stages.length,
    });
    if (!p.needsIntent && p.create) {
      const made = p.create;
      await settled(made.path);
      // The row commits with a marker saying the create is not finished.
      // Only this create deletes it, once its bytes (or folder) landed, and
      // only then does the caller hear back: a start that finds the marker
      // removes the file and its row (rollBackCreates).
      const gen = p.writes.putEntries.find((row) => row.id === made.id)?.gen ?? 0;
      await commitWrites(p.writes, null, { put: { id: made.id, gen, createdAt: now() } });
      // The file is written outside the queue: the next operation may start,
      // and waits only if it touches this path. The caller still hears back
      // once the bytes are written.
      const writing = (async () => {
        const undo = async () => {
          // What the create left on disk goes first: OPFS shows a new file,
          // empty, before any byte lands, and a folder may already exist.
          // The path was free when the create was planned, and later
          // operations on it wait for this one. Only once that removal has
          // succeeded do the row and marker go: if it fails, they stay, and
          // the next start finishes the job (rollBackCreates).
          try {
            await tree.remove(made.path);
          } catch (error) {
            dbg("create cleanup deferred", made.path, error);
            if (made.blob) hidden.set(made.path, made.id);
            return;
          }
          await commitWrites({ ...emptyWrites(), deleteEntries: [made.id] }, null, {
            remove: made.id,
          }).catch((error: unknown) => {
            // The row and marker outlive the file. Until they go, the path
            // stays reserved: a change there retires them first, so no new
            // file can land where the next start would remove it.
            dbg("create record kept after its file went", made.path, error);
            hidden.set(made.path, made.id);
          });
        };
        try {
          if (made.blob) await tree.write(made.path, made.blob);
          else await tree.mkdir(made.path);
        } catch (error) {
          await undo();
          throw storageError(error, "create this file");
        }
        try {
          await clearCreating(made.id);
        } catch (error) {
          // Not acknowledged: undo it now, or at the next start if this fails too.
          await undo();
          throw storageError(error, "create this file");
        }
        await refresh(p.after);
      })();
      const done = writing.then(
        () => undefined,
        () => undefined,
      );
      inflight.set(made.path, done);
      void done.then(() => {
        if (inflight.get(made.path) === done) inflight.delete(made.path);
      });
      // Wrapped: an async function returning a promise would adopt it.
      return { writing };
    }
    if (!p.needsIntent) {
      if (p.direct) {
        try {
          await tree.write(p.direct.path, p.direct.blob, { append: p.direct.append });
        } catch (error) {
          throw storageError(error, "save this file");
        }
      }
      await commitWrites(p.writes, null);
      await refresh(p.after);
      return null;
    }
    // 1. Stage new bytes privately. Failure leaves everything as it was.
    if (p.stages.length) {
      const stageRoot = `${STAGE_DIR}/${encodeName(p.opId)}`;
      try {
        await tree.mkdir(stageRoot);
        for (const s of p.stages) await tree.write(s.path, s.blob);
      } catch (error) {
        await tree.remove(stageRoot, { recursive: true }).catch(() => undefined);
        throw storageError(error, "save this change");
      }
    }
    // 2. The decision: once this row commits, the operation rolls forward.
    const intent: IntentRow = {
      opId: p.opId,
      createdAt: now(),
      steps: p.steps,
      staged: [...p.stages.map((s) => s.path), ...p.adoptedStages],
      writes: p.writes,
      ...(p.attempt ? { attempt: p.attempt } : {}),
    };
    try {
      await meta.transact("readwrite", (tx) => tx.put("intents", intent), { durable: true });
    } catch (error) {
      await tree
        .remove(`${STAGE_DIR}/${encodeName(p.opId)}`, { recursive: true })
        .catch(() => undefined);
      throw storageError(error, "save this change");
    }
    // 3–4. Steps, then metadata and the intent's removal together.
    try {
      await finishIntent(intent);
    } catch (error) {
      pendingRepair = { opId: p.opId, error };
      handed.clear();
      throw repairError(p.opId, error);
    }
    await refresh(p.after);
    return null;
  }

  // ── Recovery ──────────────────────────────────────────────────────

  async function replayIntents(): Promise<number> {
    const intents = await meta.transact("readonly", (tx) => tx.getAll("intents"));
    intents.sort((a, b) => a.createdAt - b.createdAt);
    for (const intent of intents) {
      try {
        await finishIntent(intent);
        dbg("replayed", intent.opId);
      } catch (error) {
        pendingRepair = { opId: intent.opId, error };
        throw repairError(intent.opId, error);
      }
    }
    pendingRepair = null;
    return intents.length;
  }

  /** Creates that died before their acknowledgement (their marker is still
   *  here): the file and its row go. Not a row that has moved on to a newer
   *  generation, and a folder that exists stays, as making one is atomic.
   *  The file goes before the row and marker, so a recovery cut short is
   *  finished by the next one. */
  async function rollBackCreates(): Promise<number> {
    const markers = await meta.transact("readonly", (tx) => tx.getAll("creating"));
    let removed = 0;
    for (const marker of markers) {
      const row = await meta.transact("readonly", (tx) => tx.get("entries", marker.id));
      let pending = row !== undefined && row.gen === marker.gen;
      if (row && pending) {
        const path = await rowPath(row, new Map());
        if (row.kind === "directory") {
          if (path !== null && (await tree.stat(homePath(path)))?.kind === "directory")
            pending = false;
        } else if (path !== null) {
          // Its length proves nothing: OPFS shows the file, empty, before
          // any byte of it lands, and a file may be empty on purpose. A file
          // that cannot be removed keeps its row and marker for the next
          // start; the rest of /Home opens as usual.
          try {
            await tree.remove(homePath(path));
          } catch (error) {
            // Hidden until a later removal succeeds (guardUnfinished).
            dbg("unfinished create kept for the next start", path, error);
            hidden.set(homePath(path), marker.id);
            continue;
          }
        }
      }
      await meta.transact("readwrite", async (tx) => {
        const current = await tx.get("entries", marker.id);
        if (pending && current && current.gen === marker.gen) {
          await tx.delete("entries", marker.id);
          await tx.delete("states", marker.id);
        }
        await tx.delete("creating", marker.id);
      });
      if (pending) removed += 1;
    }
    return removed;
  }

  async function sweepStages(): Promise<number> {
    const intents = new Set(
      (await meta.transact("readonly", (tx) => tx.getAll("intents"))).flatMap((i) => [
        ...stageDirsOf(i),
      ]),
    );
    let swept = 0;
    for (const entry of await tree.list(STAGE_DIR)) {
      if (intents.has(entry.name)) continue;
      await tree.remove(`${STAGE_DIR}/${entry.name}`, { recursive: true });
      swept += 1;
    }
    return swept;
  }

  async function collectGarbage(): Promise<number> {
    const [versions, entries] = await meta.transact(
      "readonly",
      async (tx) => [await tx.getAll("versions"), await tx.getAll("entries")] as const,
    );
    const referenced = new Set<string>();
    const versionDirs = new Set<string>();
    for (const row of versions) {
      for (const path of streamRefsOf(row)) referenced.add(path);
      versionDirs.add(`v${String(row.vid)}`);
    }
    for (const row of entries)
      for (const fork of Object.values(row.forks)) referenced.add(fork.path);
    let removed = 0;
    const sweep = async (dir: string, keepDir: (name: string) => boolean) => {
      for (const entry of await tree.list(dir)) {
        const path = `${dir}/${entry.name}`;
        if (entry.kind === "directory") {
          if (keepDir(entry.name)) {
            for (const inner of await tree.list(path)) {
              const innerPath = `${path}/${inner.name}`;
              if (!referenced.has(innerPath)) {
                await tree.remove(innerPath, { recursive: true });
                removed += 1;
              }
            }
          } else {
            await tree.remove(path, { recursive: true });
            removed += 1;
          }
        } else if (!referenced.has(path)) {
          await tree.remove(path);
          removed += 1;
        }
      }
    };
    const owners = new Set(entries.map((row) => `r${encodeName(row.id)}`));
    await sweep(HISTORY_DIR, (name) => versionDirs.has(name) || owners.has(name));
    const forkOwners = new Set(entries.map((row) => encodeName(row.id)));
    await sweep(FORKS_DIR, (name) => forkOwners.has(name));
    return removed;
  }

  async function open() {
    for (const dir of [HOME_DIR, PRIVATE_DIR, STAGE_DIR, HISTORY_DIR, FORKS_DIR])
      await tree.mkdir(dir);
    const replayed = await replayIntents();
    const abandonedCreates = await rollBackCreates();
    const counter = await meta.transact("readonly", (tx) => tx.get("counters", "vid"));
    const versions = await meta.transact("readonly", (tx) => tx.getAll("versions"));
    nextVid = Math.max(counter?.value ?? 1, ...versions.map((row) => row.vid + 1), 1);
    const abandonedStages = await sweepStages();
    const collected = await collectGarbage();
    recovery = { replayed, abandonedCreates, abandonedStages, collected };
    if (replayed || abandonedCreates || abandonedStages || collected) dbg("recovered", recovery);
  }

  function ensureOpen(): Promise<void> {
    opened ??= open().catch((error: unknown) => {
      opened = null;
      throw error;
    });
    return opened;
  }

  async function guard() {
    await ensureOpen();
    if (pendingRepair) await replayIntents();
  }

  const storage: TreeUserFsStorage = {
    name: options.name,
    deletesTrees: true,
    ownerId: options.ownerId,
    aliveOwners: options.aliveOwners,
    get recovery() {
      return recovery;
    },
    ready: () => enqueue(() => ensureOpen()),
    prepareInput(input) {
      return Promise.resolve(cloneKeepingBlobs(input) as Record<string, unknown>);
    },
    read(operation) {
      return enqueue(async () => {
        await guard();
        const overlay = createOverlay(false);
        try {
          return await operation(overlay.tx);
        } finally {
          overlay.close();
        }
      });
    },
    write(operation) {
      return enqueue(async () => {
        await guard();
        const overlay = createOverlay(true);
        const savedVid = nextVid;
        let result: Awaited<ReturnType<typeof operation>>;
        try {
          result = await operation(overlay.tx);
        } catch (error) {
          nextVid = savedVid;
          overlay.close();
          throw error;
        }
        overlay.close();
        // A failed commit leaves allocated version ids used: a pending
        // intent may hold them.
        const pending = await commit(overlay);
        return { result, pending };
      }).then(async ({ result, pending }) => {
        if (pending) await pending.writing;
        return result;
      });
    },
    isTreeBlob: (blob) => unstable.has(blob),
    async adoptStaged(take, bytes, attempt, replaces) {
      const dir = `${STAGE_DIR}/adopt-${encodeName(attempt)}-${encodeName(createId())}`;
      const path = `${dir}/file`;
      await enqueue(async () => {
        await guard();
        await tree.mkdir(dir);
      });
      // Before this resolves the file is the caller's; after, the storage's.
      try {
        await take(path);
      } catch (error) {
        await enqueue(() => tree.remove(dir, { recursive: true })).catch(() => undefined);
        throw error;
      }
      const release = () =>
        enqueue(async () => {
          // Kept while an intent still names it; a sweep at boot otherwise.
          const intents = await meta.transact("readonly", (tx) => tx.getAll("intents"));
          if (intents.some((intent) => intent.staged.includes(path))) return;
          await tree.remove(dir, { recursive: true });
        });
      const file = await tree.read(path);
      if (file.size !== bytes) {
        await release();
        throw new YoreError(
          `The adopted file has ${String(file.size)} bytes, not ${String(bytes)}`,
          "EIO",
        );
      }
      prestaged.set(file, { path, attempt, replaces });
      return { file, release };
    },
    openReader(id) {
      return enqueue(async () => {
        await guard();
        const overlay = createOverlay(false);
        const loc = await overlay.base(id);
        overlay.close();
        if (!loc) throw new YoreError(`ENOENT: id ${id}`, "ENOENT");
        if (loc.entry.kind !== "file") throw new YoreError(`Is a directory: ${id}`, "EISDIR");
        const gen = loc.row?.gen ?? 0;
        let gens = pins.get(id);
        if (!gens) pins.set(id, (gens = new Map<number, Pin>()));
        let pin = gens.get(gen);
        if (!pin) gens.set(gen, (pin = { count: 0, path: null }));
        pin.count += 1;
        const held = pin;
        const size = loc.entry.size;
        let closed = false;
        /** Where this generation's bytes are now. */
        const fileNow = () =>
          enqueue(async () => {
            if (held.path !== null) return tree.read(held.path);
            const now = createOverlay(false);
            const at = await now.base(id);
            now.close();
            if (!at || (at.row?.gen ?? 0) !== gen)
              throw new YoreError(`The bytes of ${id} being read are gone`, "EIO");
            return tree.read(homePath(at.path));
          });
        return {
          size,
          async read(offset, length) {
            if (closed) throw new YoreError("The reader is closed", "EBADF");
            const end = Math.min(size, offset + length);
            if (offset >= end) return new Uint8Array(0);
            let lastError: unknown = null;
            for (let attempt = 0; attempt < 3; attempt++) {
              const file = await fileNow();
              try {
                return new Uint8Array(await file.slice(offset, end).arrayBuffer());
              } catch (error) {
                // The file changed under this read: find the same bytes again.
                if (errorName(error) !== "NotReadableError" && errorName(error) !== "NotFoundError")
                  throw error;
                lastError = error;
              }
            }
            throw repairError(`read ${id}`, lastError);
          },
          close() {
            if (closed) return Promise.resolve();
            closed = true;
            return enqueue(async () => {
              held.count -= 1;
              if (held.count > 0) return;
              gens.delete(gen);
              if (!gens.size) pins.delete(id);
              if (held.path === null) return;
              const versions = await meta.transact("readonly", (tx) =>
                tx.getAllBy("versions", "byRecord", id),
              );
              const kept = held.path;
              if (!versions.some((row) => streamRefsOf(row).includes(kept)))
                await tree.remove(kept);
            });
          },
        };
      });
    },
    stabilize<T>(value: T): Promise<{ value: T } | null> {
      return enqueue(async () => {
        const result = await stabilizeValue(value);
        return result.ok ? { value: result.value as T } : null;
      });
    },
    readVersion(vid) {
      return enqueue(async () => {
        await guard();
        const row = await meta.transact("readonly", (tx) => tx.get("versions", vid));
        if (!row) return null;
        const entry =
          (await meta.transact("readonly", (tx) => tx.get("entries", row.recordId))) ?? null;
        return {
          vid: row.vid,
          recordId: row.recordId,
          ts: row.ts,
          size: row.size,
          snapshot: await fullSnapshot(row, entry),
          session: row.session ?? null,
          reason: row.reason,
          label: row.label ?? null,
        };
      });
    },
    async dispose() {
      if (disposed) return;
      await queue;
      await Promise.all(inflight.values());
      disposed = true;
      handed.clear();
      await meta.close();
    },
  };
  return storage;
}

/** A record with its tree-file Blobs left out (a listing, a write's result):
 *  metadata, with bytes from the single-record reads. Blobs the caller
 *  supplied, and small ones already in memory, stay. */
function withoutTreeBlobs<R extends UserRecord>(record: R, isTreeBlob: (b: Blob) => boolean): R {
  const out = { ...record } as Record<string, unknown>;
  const large = (value: unknown) => value instanceof Blob && isTreeBlob(value);
  if (large(out.blob)) delete out.blob;
  if (Array.isArray(out.blobs) && out.blobs.some(large)) delete out.blobs;
  if (out.forks && typeof out.forks === "object") {
    const forks = Object.fromEntries(
      Object.entries(out.forks as Record<string, unknown>).filter(([, value]) => !large(value)),
    );
    if (Object.keys(forks).length) out.forks = forks;
    else delete out.forks;
  }
  return out as R;
}

/**
 * The tree storage behind the shared engine, with the IndexedDB store's read
 * semantics at the boundary: a Blob a caller gets from a single-record read
 * stays readable whatever later happens to the file. Bulk reads the
 * dispatcher consumes at once (`statMany` for readTexts) stay uncopied.
 */
export function createTreeUserFs(
  storage: TreeUserFsStorage,
  options: { now?: () => number; createId?: () => string } = {},
): UserFsBackend & {
  openReadSource(subPath: string): Promise<TreeReader>;
  concurrentCreates: number;
  adoptVerified(
    subPath: string,
    take: (stagePath: string) => Promise<void>,
    options: AdoptOptions,
  ): Promise<UserRecord & { path: string | null }>;
} {
  const engine = createUserFs({ storage, ...options });
  const strip = <R extends UserRecord>(record: R) =>
    withoutTreeBlobs(record, (blob) => storage.isTreeBlob(blob));
  async function stable<T>(read: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const value = await read();
      const result = await storage.stabilize(value);
      if (result !== null) return result.value;
      if (attempt >= 4) throw new YoreError("The file kept changing while it was read", "EAGAIN");
    }
  }
  return {
    ...engine,
    // Creates overlap their file writes (commit()); folder copy may issue
    // a few at once.
    concurrentCreates: 4,
    stat: (subPath) => stable(() => engine.stat(subPath)),
    read: (subPath) => stable(() => engine.read(subPath)),
    statById: (id) => stable(() => engine.statById(id)),
    readById: (id) => stable(() => engine.readById(id)),
    readVersionById: (id, vid) => stable(() => engine.readVersionById(id, vid)),
    /** Publishes a file someone else wrote and verified by moving it in. The
     *  caller owns the file until `take` has moved it; then this does. */
    async adoptVerified(subPath, take, options) {
      let adopted: Awaited<ReturnType<typeof storage.adoptStaged>>;
      try {
        adopted = await storage.adoptStaged(take, options.bytes, options.attempt, options.replaces);
      } catch (error) {
        // A retry whose file this storage already took: if that attempt was
        // published, its receipt is the answer — never a second publish.
        if (error instanceof Error && error.name === "NotFoundError") {
          const current = await engine.stat(subPath);
          if (current && current.adoptAttempt === options.attempt) return strip(current);
        }
        throw error;
      }
      try {
        return strip(
          await engine.write(subPath, {
            ...options.record,
            adoptAttempt: options.attempt,
            blob: adopted.file,
          }),
        );
      } finally {
        await adopted.release();
      }
    },
    /** A ranged reader that keeps the file's current bytes while it is
     *  open: no copy, whatever happens to the file. */
    async openReadSource(subPath: string) {
      const record = await engine.stat(subPath);
      if (!record) throw new YoreError(`ENOENT: ${subPath}`, "ENOENT");
      return storage.openReader(record.id);
    },
    async list(subPath) {
      return (await engine.list(subPath)).map(strip);
    },
    async write(subPath, record, ctx) {
      return strip(await engine.write(subPath, record, ctx));
    },
    async mkdir(subPath, init) {
      return strip(await engine.mkdir(subPath, init));
    },
    async patch(subPath, partial, ctx) {
      return strip(await engine.patch(subPath, partial, ctx));
    },
    async move(from, to, opts) {
      return strip(await engine.move(from, to, opts));
    },
    async writeById(id, record, ctx) {
      return strip(await engine.writeById(id, record, ctx));
    },
    async patchById(id, partial, ctx) {
      return strip(await engine.patchById(id, partial, ctx));
    },
    async renameById(id, opts) {
      return strip(await engine.renameById(id, opts));
    },
    async restoreVersionById(id, vid, ctx) {
      return strip(await engine.restoreVersionById(id, vid, ctx));
    },
  };
}
