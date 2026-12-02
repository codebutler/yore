// The two physical seams under the tree-backed userFS storage (#2558,
// docs/yorefs-storage.md): a byte tree that owns ordinary names, directory
// membership, live lengths and bytes, and a transactional metadata store that
// owns only what the tree cannot carry — persistent identity, Yore
// attributes, history rows, sessions and cross-store intents.
//
// The browser binds an OPFS directory and an IndexedDB database; tests bind
// the in-memory pair in memory-tree-store.ts. Nothing above
// tree-user-fs.ts sees either seam.

import type { RecordVersionState, SessionRow } from "../versions-policy.ts";

/** One item of a byte tree. Paths are `/`-separated and relative to the
 *  tree's root; `""` is the root itself. The storage keeps the live Home tree
 *  under `home/` and its private area (stages, history, forks) under
 *  `private/` of one tree, so publishing a staged file is a move. */
export interface TreeEntry {
  readonly name: string;
  readonly kind: "file" | "directory";
  /** Live length in bytes; 0 for a directory. */
  readonly size: number;
  /** Last change in milliseconds since 1970; 0 when the tree has none
   *  (OPFS directories). */
  readonly modifiedAt: number;
}

/**
 * Live names and bytes.
 *
 * `read` returns a snapshot that the binding may invalidate when the entry is
 * next rewritten, appended, moved or removed (an OPFS `File`). `write`
 * replaces a file atomically (a reader sees the old or the new bytes, never a
 * mix) unless `append` is set, in which case the bytes are added in place.
 * An append that fails adds nothing: a binding that writes in pieces takes
 * back the pieces it wrote (an OPFS sync access handle runs out of quota part
 * way through a large append). When it cannot, it rejects with an error
 * named `APPEND_NOT_UNDONE`, and the file may end with part of the append.
 * `move` moves a FILE and replaces a file at the destination; directories are
 * moved by the storage, one file at a time, unless the binding offers
 * `moveDirectory`. Every method rejects with an `Error` whose `name` is the
 * DOM exception name (`NotFoundError`, `QuotaExceededError`,
 * `TypeMismatchError`, …) or whose `code` is an errno name.
 */
/** The name of a failed append's error when the part already written could
 *  not be taken back. */
export const APPEND_NOT_UNDONE = "AppendNotUndoneError";

export interface ByteTree {
  stat(path: string): Promise<TreeEntry | null>;
  list(path: string): Promise<TreeEntry[]>;
  read(path: string): Promise<Blob>;
  /** Create one directory; succeeds when it already exists. */
  mkdir(path: string): Promise<void>;
  write(path: string, data: Blob, options?: { readonly append?: boolean }): Promise<void>;
  /** Shrink a file in place. */
  truncate(path: string, size: number): Promise<void>;
  move(from: string, to: string): Promise<void>;
  moveDirectory?(from: string, to: string): Promise<void>;
  /** Remove a file or a directory (with `recursive`, and its contents).
   *  Succeeds when nothing is there. */
  remove(path: string, options?: { readonly recursive?: boolean }): Promise<void>;
}

/** Where a stream's bytes are. A `live` stream is the record's ordinary file
 *  at the generation named; a `private` one is an immutable file in the
 *  private area (a store path). */
export type StreamRef =
  | { readonly at: "live"; readonly gen: number }
  | { readonly at: "private"; readonly path: string };

/** How a record's main stream is presented in its fields. */
export type ContentKind = "none" | "text" | "data-url" | "blob" | "blobs";

export interface ForkRef {
  readonly path: string;
  readonly type: string;
}

/** The Yore side of a tree item: identity and attributes. A tree item with
 *  no row is an ordinary file or folder whose id is derived from its path. */
export interface EntryRow {
  id: string;
  parentId: string | null;
  name: string;
  kind: "file" | "directory";
  /** Every record field but the invariants and the payload. */
  attrs: Record<string, unknown>;
  modifiedAt: number;
  content: ContentKind;
  /** The main Blob's `type`, or a data URL's media type. */
  contentType: string;
  /** Bumped each time new main bytes are installed. */
  gen: number;
  forks: Record<string, ForkRef>;
}

/** A version's row. The snapshot's payload is described by `main`/`forks`;
 *  the rest of the snapshot is plain data. */
export interface VersionMetaRow {
  vid: number;
  recordId: string;
  ts: number;
  size: number;
  session?: string | null;
  reason?: string;
  label?: string | null;
  snapshot: {
    id: string;
    parentId: string | null;
    name: string;
    modifiedAt: number;
    attrs: Record<string, unknown>;
    content: ContentKind;
    contentType: string;
    main: StreamRef | null;
    forks: Record<string, ForkRef>;
  };
}

/** One filesystem step a committed intent still owes. Every step can be
 *  replayed: recovery may run it again after a crash at any point. */
export type TreeStep =
  /** Move a file. Done when `from` is gone and `to` exists. */
  | { readonly op: "move"; readonly from: string; readonly to: string }
  /** Move the live file to its history name. Once `to` exists the step is
   *  done, whatever is at `from` (the replacement may already be there). */
  | { readonly op: "rotate"; readonly from: string; readonly to: string }
  | { readonly op: "mkdir"; readonly path: string }
  /** Remove what is at `path` — only when it is of `kind`, when given, so a
   *  replay never removes what a later step put at the same path. */
  | {
      readonly op: "remove";
      readonly path: string;
      readonly recursive: boolean;
      readonly kind?: "file" | "directory";
    };

/** Metadata writes an operation owes once its filesystem steps are done. */
export interface MetaWrites {
  putEntries: EntryRow[];
  deleteEntries: string[];
  putVersions: VersionMetaRow[];
  deleteVersions: number[];
  putSessions: SessionRow[];
  deleteSessions: string[];
  putStates: RecordVersionState[];
  deleteStates: string[];
  counters: CounterRow[];
}

/** A decision to roll an operation forward (the doc's step 2). */
export interface IntentRow {
  opId: string;
  createdAt: number;
  steps: TreeStep[];
  /** Private files staged before the decision; removed after publication. */
  staged: string[];
  /** The caller's id for an adopted file's publication attempt. */
  attempt?: string;
  writes: MetaWrites;
}

/**
 * A new file or folder whose row is committed but whose create has not been
 * acknowledged yet. The row and this marker commit together, and only the
 * create itself deletes the marker, after its bytes (or its folder) landed
 * and before the caller hears back. At the next start a marker still here
 * means the create never finished: recovery removes the file and its row,
 * unless the row has moved on to a newer generation (#2558).
 */
export interface CreatingRow {
  /** The created entry's id. */
  id: string;
  /** The entry's generation when it was created. */
  gen: number;
  createdAt: number;
}

export interface CounterRow {
  name: string;
  value: number;
}

export interface MetaSchema {
  entries: EntryRow;
  versions: VersionMetaRow;
  sessions: SessionRow;
  states: RecordVersionState;
  intents: IntentRow;
  counters: CounterRow;
  creating: CreatingRow;
}

export type MetaStoreName = keyof MetaSchema;

/** Secondary lookups every binding provides. */
export interface MetaIndexes {
  entries: { byLocation: [string | null, string]; byParent: string | null };
  versions: { byRecord: string };
  sessions: { byRecord: string };
}

type IndexKey<S extends MetaStoreName> = S extends keyof MetaIndexes ? MetaIndexes[S] : never;

export type MetaPrimaryKey = string | number;

/**
 * One transaction. Its callback may await only these methods: an IndexedDB
 * binding commits once nothing is pending.
 */
export interface MetaTx {
  get<S extends MetaStoreName>(store: S, key: MetaPrimaryKey): Promise<MetaSchema[S] | undefined>;
  getAll<S extends MetaStoreName>(store: S): Promise<MetaSchema[S][]>;
  getAllBy<S extends keyof MetaIndexes>(
    store: S,
    index: keyof MetaIndexes[S] & string,
    key: IndexKey<S>[keyof IndexKey<S>],
  ): Promise<MetaSchema[S][]>;
  put<S extends MetaStoreName>(store: S, value: MetaSchema[S]): Promise<void>;
  delete(store: MetaStoreName, key: MetaPrimaryKey): Promise<void>;
}

export interface MetaStore {
  /** Runs `operation` in one transaction: all of its writes commit or none.
   *  `durable` asks for the commit to reach the disk before it resolves (an
   *  intent: the decision to roll forward); otherwise the store's default
   *  durability applies, as for the old IndexedDB store. */
  transact<T>(
    mode: "readonly" | "readwrite",
    operation: (tx: MetaTx) => Promise<T>,
    options?: { readonly durable?: boolean },
  ): Promise<T>;
  close(): Promise<void>;
}

/** The primary key of each store's rows. */
export function metaKey(store: MetaStoreName, row: object): MetaPrimaryKey {
  const value = Reflect.get(row, META_KEY_PATHS[store]) as unknown;
  if (typeof value !== "string" && typeof value !== "number")
    throw new TypeError(`Metadata row for ${store} has no key`);
  return value;
}

export const META_KEY_PATHS: Record<MetaStoreName, string> = {
  entries: "id",
  versions: "vid",
  sessions: "sid",
  states: "recordId",
  intents: "opId",
  counters: "name",
  creating: "id",
};

/** The index key of a row, for bindings that index in memory. */
export function metaIndexKey(
  store: MetaStoreName,
  index: string,
  row: object,
): string | null | [string | null, string] | undefined {
  const get = (key: string) => Reflect.get(row, key) as string | null;
  if (store === "entries" && index === "byLocation") return [get("parentId"), get("name") ?? ""];
  if (store === "entries" && index === "byParent") return get("parentId");
  if ((store === "versions" || store === "sessions") && index === "byRecord")
    return get("recordId");
  return undefined;
}
