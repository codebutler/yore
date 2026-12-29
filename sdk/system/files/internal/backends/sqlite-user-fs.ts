import { promiseFrom } from "../../../../std/promise.ts";
import { YoreError } from "../../../../std/errors.ts";
import { createSqliteOwner } from "./sqlite-owner.ts";
import type { SqliteDatabase, SqliteFileHost, SqliteRow } from "./sqlite-host.ts";
import type { LedgerStore } from "../version-ledger.ts";
import type { SessionRow, RecordVersionState } from "../versions-policy.ts";
// Native-only SQLite storage for the shared userFS inode engine.
//
// The caller owns an explicit, already-existing root directory. This module
// creates and owns only the fixed database file and SQLite's adjacent WAL/SHM
// sidecars. It never guesses a profile directory and never deletes files.

import { createUserFs } from "../user-fs-core.ts";
import {
  USER_FS_ROOT_ID,
  UserFsTransactionInactiveError,
  type UserFsReadTransaction,
  type UserFsStorage,
  type UserFsWriteTransaction,
  type UserRecord,
  type VersionRow,
} from "../user-fs-contract.ts";

export const NATIVE_SQLITE_USER_FS_DATABASE_FILE = "yore-user-fs.sqlite3";
export const NATIVE_SQLITE_USER_FS_SCHEMA_VERSION = 2;
export const NATIVE_SQLITE_USER_FS_CODEC_VERSION = 1;

const APPLICATION_ID = 0x59554653; // "YUFS"
const BUSY_TIMEOUT_MS = 5000;
const RECORD_INVARIANTS = new Set(["id", "parentId", "name", "type", "modifiedAt"]);

type BlobProvenance = {
  id: string;
  mime: string;
  size: number;
  bytes: Uint8Array;
  persisted: boolean;
};

type EncodedValue =
  | ["null"]
  | ["undefined"]
  | ["boolean", boolean]
  | ["number", number | "-0"]
  | ["string", string]
  | ["array", EncodedValue[]]
  | ["object", Array<[string, EncodedValue]>]
  | ["blob", string];

type VersionSqlRow = {
  history: string;
  vid: number;
  record_id: string;
  ts: number;
  size: number;
  snapshot: string;
};

export interface NativeSqliteUserFsStorage extends UserFsStorage {
  readonly databasePath: string;
  /** Stage a historic version with its original ID; reserved for profile import. */
  importVersionSnapshot(input: VersionRow): Promise<void>;
}

// Each filesystem owns its admission queue and transaction factories. Keeping
// generic executors outside the factory avoids capturing a generic closure.
interface StorageQueue {
  disposed: boolean;
  tail: Promise<void>;
}

function enqueue<T>(queue: StorageQueue, operation: () => Promise<T> | T): Promise<T> {
  if (queue.disposed) return Promise.reject(storageDisposedError());
  const result = queue.tail.then(operation, operation);
  queue.tail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

/** What a program is told of a failed write: that there is no more room, by name. */
const named = (error: unknown, host: SqliteFileHost): unknown =>
  host.isFull(error)
    ? new YoreError("There is no more room on this disk.", "ENOSPC", { cause: error })
    : error;

function transact<T, Transaction>(
  queue: StorageQueue,
  host: SqliteFileHost,
  openDatabase: () => Promise<SqliteDatabase>,
  writable: boolean,
  createTransaction: (
    sql: SqliteDatabase,
    assertActive: () => void,
    persistedAfterCommit: Set<BlobProvenance>,
  ) => Transaction,
  operation: (transaction: Transaction) => Promise<T>,
): Promise<T> {
  return enqueue(queue, async () => {
    const sql = await openDatabase().catch((error: unknown) => {
      throw named(error, host);
    });
    let active = true;
    let begun = false;
    const persistedAfterCommit = new Set<BlobProvenance>();
    const assertActive = () => {
      if (!active) throw new UserFsTransactionInactiveError();
    };
    try {
      sql.exec(writable ? "BEGIN IMMEDIATE" : "BEGIN");
      begun = true;
      const transaction = createTransaction(sql, assertActive, persistedAfterCommit);
      const result: T = await operation(transaction);
      active = false;
      sql.exec("COMMIT");
      begun = false;
      for (const provenance of persistedAfterCommit) provenance.persisted = true;
      return result;
    } catch (error) {
      active = false;
      if (begun) {
        try {
          sql.exec("ROLLBACK");
        } catch (rollbackError) {
          // When it is full, SQLite has taken the transaction back already.
          if (host.isFull(error)) throw named(error, host);
          throw new AggregateError(
            [error, rollbackError],
            "Native SQLite userFS operation and rollback both failed",
            { cause: error },
          );
        }
      }
      throw named(error, host);
    }
  });
}

function storageDisposedError() {
  return new Error("Native SQLite user filesystem is disposed");
}

function unsupported(path: string, detail: string): never {
  throw new TypeError(`Native SQLite userFS codec does not support ${detail} at ${path}`);
}

function defineValue(target: Record<string, unknown>, key: string, value: unknown) {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function validateString(value: unknown, label: string, { empty = true }: { empty?: boolean } = {}) {
  if (typeof value !== "string" || (!empty && value.length === 0) || value.includes("\0")) {
    throw new TypeError(`Invalid ${label}`);
  }
  return value;
}

function validateFiniteNumber(value: unknown, label: string) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError(`Invalid ${label}`);
  }
  return value;
}

function validateSafeNonnegativeInteger(value: unknown, label: string) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`Invalid ${label}`);
  }
  return value;
}

function validateRecord(record: unknown): UserRecord {
  if (!record || typeof record !== "object" || Array.isArray(record) || record instanceof Blob) {
    throw new TypeError("Invalid userFS record");
  }
  const candidate = record as Partial<UserRecord>;
  const id = validateString(candidate.id, "record id", { empty: false });
  const parentId =
    candidate.parentId === null
      ? null
      : validateString(candidate.parentId, "record parent id", { empty: false });
  const name = validateString(candidate.name, "record name");
  const type = validateString(candidate.type, "record type", { empty: false });
  validateFiniteNumber(candidate.modifiedAt, "record modifiedAt");
  if (id === USER_FS_ROOT_ID) {
    if (parentId !== null || name !== "" || type !== "folder") {
      throw new TypeError("Invalid userFS root record");
    }
  } else if (parentId === null) {
    throw new TypeError("Only the userFS root may have a null parent");
  }
  return candidate as UserRecord;
}

function newBlobId() {
  return crypto.randomUUID();
}

function readPragmaNumber(database: SqliteDatabase, pragma: string) {
  const row = database.query(`PRAGMA ${pragma}`).get() as Record<string, unknown> | null;
  const value = row && Object.values(row)[0];
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`SQLite returned invalid PRAGMA ${pragma}`);
  }
  return value;
}

function createSchema(database: SqliteDatabase) {
  database.exec(`
    CREATE TABLE metadata (
      key TEXT PRIMARY KEY NOT NULL,
      value TEXT NOT NULL
    ) STRICT;
    CREATE TABLE blobs (
      id TEXT PRIMARY KEY NOT NULL CHECK(length(id) > 0 AND instr(id, char(0)) = 0),
      mime TEXT NOT NULL CHECK(instr(mime, char(0)) = 0),
      size INTEGER NOT NULL CHECK(size >= 0 AND size = length(bytes)),
      bytes BLOB NOT NULL
    ) STRICT;
    CREATE TABLE records (
      id TEXT PRIMARY KEY NOT NULL CHECK(length(id) > 0 AND instr(id, char(0)) = 0),
      parent_id TEXT CHECK(parent_id IS NULL OR (length(parent_id) > 0 AND instr(parent_id, char(0)) = 0)),
      name TEXT NOT NULL CHECK(instr(name, char(0)) = 0),
      type TEXT NOT NULL CHECK(length(type) > 0 AND instr(type, char(0)) = 0),
      modified_at REAL NOT NULL,
      payload TEXT NOT NULL CHECK(json_valid(payload)),
      UNIQUE(parent_id, name)
    ) STRICT;
    CREATE INDEX records_by_parent ON records(parent_id, id);
    CREATE TABLE versions (
      vid INTEGER PRIMARY KEY AUTOINCREMENT,
      record_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
      ts REAL NOT NULL,
      size INTEGER NOT NULL CHECK(size >= 0),
      snapshot TEXT NOT NULL CHECK(json_valid(snapshot))
    ) STRICT;
    CREATE INDEX versions_by_record ON versions(record_id, vid);
    CREATE TABLE record_blobs (
      record_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
      blob_id TEXT NOT NULL REFERENCES blobs(id),
      PRIMARY KEY(record_id, blob_id)
    ) STRICT, WITHOUT ROWID;
    CREATE TABLE version_blobs (
      vid INTEGER NOT NULL REFERENCES versions(vid) ON DELETE CASCADE,
      blob_id TEXT NOT NULL REFERENCES blobs(id),
      PRIMARY KEY(vid, blob_id)
    ) STRICT, WITHOUT ROWID;
  `);
  addHistorySchema(database);
  database
    .query("INSERT INTO metadata(key, value) VALUES (?, ?), (?, ?)")
    .run(
      "schema_version",
      String(NATIVE_SQLITE_USER_FS_SCHEMA_VERSION),
      "codec_version",
      String(NATIVE_SQLITE_USER_FS_CODEC_VERSION),
    );
  database.exec(`PRAGMA application_id = ${String(APPLICATION_ID)}`);
  database.exec(`PRAGMA user_version = ${String(NATIVE_SQLITE_USER_FS_SCHEMA_VERSION)}`);
}

function addHistorySchema(database: SqliteDatabase) {
  database.exec(`
    ALTER TABLE versions ADD COLUMN history TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(history));
    CREATE TABLE sessions (sid TEXT PRIMARY KEY NOT NULL, record_id TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload))) STRICT;
    CREATE INDEX sessions_by_record ON sessions(record_id);
    CREATE TABLE version_state (record_id TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload))) STRICT;
  `);
}

function verifySchema(database: SqliteDatabase, version = NATIVE_SQLITE_USER_FS_SCHEMA_VERSION) {
  if (readPragmaNumber(database, "application_id") !== APPLICATION_ID) {
    throw new Error("Native SQLite userFS application id mismatch");
  }
  if (readPragmaNumber(database, "user_version") !== version) {
    throw new Error("Native SQLite userFS schema version mismatch");
  }
  const metadata = database
    .query("SELECT key, value FROM metadata WHERE key IN ('schema_version', 'codec_version')")
    .all() as Array<{ key: string; value: string }>;
  const values = new Map(metadata.map(({ key, value }) => [key, value]));
  if (values.get("schema_version") !== String(version)) {
    throw new Error("Native SQLite userFS metadata schema version mismatch");
  }
  if (values.get("codec_version") !== String(NATIVE_SQLITE_USER_FS_CODEC_VERSION)) {
    throw new Error("Native SQLite userFS codec version mismatch");
  }
  const requiredTables = [
    "blobs",
    "metadata",
    "record_blobs",
    "records",
    "version_blobs",
    "versions",
  ];
  if (version >= 2) requiredTables.push("sessions", "version_state");
  requiredTables.sort();
  const tables = database
    .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((row: unknown) => (row as { name: string }).name)
    .sort();
  if (JSON.stringify(tables) !== JSON.stringify(requiredTables)) {
    throw new Error("Native SQLite userFS table set mismatch");
  }
}

function initializeOrVerifySchema(database: SqliteDatabase) {
  const isOurs = () => readPragmaNumber(database, "application_id") === APPLICATION_ID;
  const version = () => readPragmaNumber(database, "user_version");
  if (isOurs() && version() === NATIVE_SQLITE_USER_FS_SCHEMA_VERSION) {
    verifySchema(database);
    return;
  }
  // Several programs may open it at once. The first makes or upgrades it while
  // the others wait here, so what it is counts only from here on.
  database.exec("BEGIN IMMEDIATE");
  try {
    const tables = database
      .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all();
    if (
      readPragmaNumber(database, "application_id") === 0 &&
      version() === 0 &&
      tables.length === 0
    ) {
      createSchema(database);
    } else if (isOurs() && version() === 1) {
      verifySchema(database, 1);
      addHistorySchema(database);
      database
        .query("UPDATE metadata SET value = ? WHERE key = 'schema_version'")
        .run(String(NATIVE_SQLITE_USER_FS_SCHEMA_VERSION));
      database.exec(`PRAGMA user_version = ${String(NATIVE_SQLITE_USER_FS_SCHEMA_VERSION)}`);
    }
    verifySchema(database);
    database.exec("COMMIT");
  } catch (error) {
    try {
      database.exec("ROLLBACK");
    } catch {
      // On a full disk SQLite has taken it back already; the caller closes the
      // database in any case. What went wrong first is what counts.
    }
    throw error;
  }
}

/** Switches to WAL. Where two programs do that at once, SQLite tells one at once
 *  that the database is busy, whatever its busy timeout: it tries again. */
async function writeAheadLog(database: SqliteDatabase, host: SqliteFileHost): Promise<unknown> {
  const deadline = performance.now() + BUSY_TIMEOUT_MS;
  for (;;) {
    try {
      return database.query("PRAGMA journal_mode = WAL").get()?.journal_mode;
    } catch (error) {
      if (!host.isBusy(error) || performance.now() >= deadline) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export function createSqliteUserFsStorage({
  rootDirectory,
  host,
}: {
  rootDirectory: string;
  host: SqliteFileHost;
}): NativeSqliteUserFsStorage {
  if (
    !rootDirectory ||
    !rootDirectory.startsWith("/") ||
    rootDirectory.includes("\0") ||
    rootDirectory.split("/").some((segment) => segment === "." || segment === "..")
  ) {
    throw new TypeError("Native SQLite userFS requires an explicit absolute root directory");
  }
  const root = rootDirectory === "/" ? "/" : rootDirectory.replace(/\/+$/, "");
  if (root === "/") {
    throw new TypeError("Native SQLite userFS requires a dedicated root directory");
  }
  const databasePath = `${root === "/" ? "" : root}/${NATIVE_SQLITE_USER_FS_DATABASE_FILE}`;
  const owner = createSqliteOwner(databasePath, host);
  const blobProvenance = new WeakMap<Blob, BlobProvenance>();
  // The content of a stored blob never changes, so one that is still in memory
  // is not read again. It is always a copy of our own: a caller's Blob may be of
  // a file, and change with it.
  const inMemory = new Map<string, WeakRef<Blob>>();
  const forgotten = new FinalizationRegistry<string>((id) => {
    if (!inMemory.get(id)?.deref()) inMemory.delete(id);
  });
  const remember = (blob: Blob, provenance: BlobProvenance) => {
    blobProvenance.set(blob, provenance);
    inMemory.set(provenance.id, new WeakRef(blob));
    forgotten.register(blob, provenance.id);
  };
  let database: SqliteDatabase | null = null;
  let rootValidationPromise: Promise<void> | null = null;
  const queue: StorageQueue = { disposed: false, tail: Promise.resolve() };
  let disposePromise: Promise<void> | null = null;

  const assertNotDisposed = () => {
    if (queue.disposed) throw storageDisposedError();
  };

  const validateRoot = () => {
    if (rootValidationPromise) return rootValidationPromise;
    rootValidationPromise = (async () => {
      if (!(await host.isDirectory(root))) {
        throw new TypeError("Native SQLite userFS root is not a directory");
      }
    })();
    return rootValidationPromise;
  };

  const openDatabase = async () => {
    await validateRoot();
    if (database) return database;
    const opened = host.open(databasePath, { create: true });
    try {
      // Connection-local safety may be configured before ownership is known;
      // persistent WAL mode must wait until the schema/application id proves
      // this is our database.
      opened.exec("PRAGMA foreign_keys = ON");
      opened.exec(`PRAGMA busy_timeout = ${String(BUSY_TIMEOUT_MS)}`);
      if (readPragmaNumber(opened, "foreign_keys") !== 1) {
        throw new Error("Native SQLite userFS could not enable foreign keys");
      }
      initializeOrVerifySchema(opened);
      if ((await writeAheadLog(opened, host)) !== "wal") {
        throw new Error("Native SQLite userFS could not enable WAL mode");
      }
      opened.exec("PRAGMA synchronous = FULL");
      owner.acquire();
      database = opened;
      return opened;
    } catch (error) {
      opened.close();
      throw error;
    }
  };

  const capturePrepared = (value: unknown, path: string, seen: WeakSet<object>): unknown => {
    if (
      value === null ||
      value === undefined ||
      typeof value === "string" ||
      typeof value === "boolean"
    ) {
      return value;
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) unsupported(path, "a non-finite number");
      return value;
    }
    if (value instanceof Blob) {
      if (!blobProvenance.has(value) && Object.getPrototypeOf(value) !== Blob.prototype) {
        unsupported(path, "a Blob subclass");
      }
      return value;
    }
    if (typeof value !== "object") unsupported(path, typeof value);
    if (seen.has(value)) unsupported(path, "a cyclic or shared object graph");
    seen.add(value);
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) {
        unsupported(path, "an Array subclass");
      }
      const arrayKeys = Reflect.ownKeys(value);
      const expectedKeys = new Set<string>(["length"]);
      for (let index = 0; index < value.length; index++) expectedKeys.add(String(index));
      if (
        arrayKeys.length !== expectedKeys.size ||
        arrayKeys.some((key) => typeof key !== "string" || !expectedKeys.has(key))
      ) {
        unsupported(path, "symbolic or non-index array properties");
      }
      const result: unknown[] = [];
      for (let index = 0; index < value.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, index);
        if (!descriptor) unsupported(`${path}[${String(index)}]`, "a sparse array");
        if (!("value" in descriptor)) unsupported(`${path}[${String(index)}]`, "an accessor");
        result.push(capturePrepared(descriptor.value, `${path}[${String(index)}]`, seen));
      }
      return result;
    }
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      unsupported(path, "a non-plain object");
    }
    const ownKeys = Reflect.ownKeys(value);
    const keys = Object.keys(value);
    if (ownKeys.length !== keys.length || ownKeys.some((key) => typeof key !== "string")) {
      unsupported(path, "symbolic or non-enumerable properties");
    }
    const result: Record<string, unknown> = {};
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !("value" in descriptor)) unsupported(`${path}.${key}`, "an accessor");
      defineValue(result, key, capturePrepared(descriptor.value, `${path}.${key}`, seen));
    }
    return result;
  };

  const materializePrepared = async (
    value: unknown,
    preparedBlobs: WeakMap<Blob, Blob>,
  ): Promise<unknown> => {
    if (value instanceof Blob) {
      const priorClone = preparedBlobs.get(value);
      if (priorClone) return priorClone;
      const existing = blobProvenance.get(value);
      if (existing) {
        const clone = new Blob([value], { type: existing.mime });
        remember(clone, existing);
        preparedBlobs.set(value, clone);
        return clone;
      }
      const bytes = new Uint8Array(await Blob.prototype.arrayBuffer.call(value));
      const clone = new Blob([bytes], { type: value.type });
      const provenance: BlobProvenance = {
        id: newBlobId(),
        mime: clone.type,
        size: clone.size,
        bytes,
        persisted: false,
      };
      remember(clone, provenance);
      preparedBlobs.set(value, clone);
      return clone;
    }
    if (Array.isArray(value)) {
      const result: unknown[] = [];
      for (const item of value) result.push(await materializePrepared(item, preparedBlobs));
      return result;
    }
    if (value && typeof value === "object") {
      const result: Record<string, unknown> = {};
      for (const key of Object.keys(value)) {
        defineValue(
          result,
          key,
          await materializePrepared((value as Record<string, unknown>)[key], preparedBlobs),
        );
      }
      return result;
    }
    return value;
  };

  const encodeValue = (
    value: unknown,
    path: string,
    seen: WeakSet<object>,
    referencedBlobs: Map<string, BlobProvenance>,
  ): EncodedValue => {
    if (value === null) return ["null"];
    if (value === undefined) return ["undefined"];
    if (typeof value === "boolean") return ["boolean", value];
    if (typeof value === "string") return ["string", value];
    if (typeof value === "number") {
      if (!Number.isFinite(value)) unsupported(path, "a non-finite number");
      return ["number", Object.is(value, -0) ? "-0" : value];
    }
    if (value instanceof Blob) {
      const provenance = blobProvenance.get(value);
      if (!provenance) {
        throw new TypeError(`Blob at ${path} was not prepared before the SQLite transaction`);
      }
      referencedBlobs.set(provenance.id, provenance);
      return ["blob", provenance.id];
    }
    if (typeof value !== "object") unsupported(path, typeof value);
    if (seen.has(value)) unsupported(path, "a cyclic or shared object graph");
    seen.add(value);
    if (Array.isArray(value)) {
      return [
        "array",
        value.map((item, index) =>
          encodeValue(item, `${path}[${String(index)}]`, seen, referencedBlobs),
        ),
      ];
    }
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      unsupported(path, Object.prototype.toString.call(value));
    }
    return [
      "object",
      Object.keys(value).map((key) => [
        key,
        encodeValue(
          (value as Record<string, unknown>)[key],
          `${path}.${key}`,
          seen,
          referencedBlobs,
        ),
      ]),
    ];
  };

  const decodeValue = (
    sql: SqliteDatabase,
    encoded: unknown,
    path: string,
    loadedBlobs: Map<string, Blob>,
  ): unknown => {
    if (!Array.isArray(encoded) || typeof encoded[0] !== "string") {
      throw new Error(`Corrupt native SQLite userFS value at ${path}`);
    }
    const parts: unknown[] = encoded;
    const [tag, payload] = parts;
    if (tag === "null" && encoded.length === 1) return null;
    if (tag === "undefined" && encoded.length === 1) return undefined;
    if (tag === "boolean" && encoded.length === 2 && typeof payload === "boolean") return payload;
    if (tag === "string" && encoded.length === 2 && typeof payload === "string") return payload;
    if (tag === "number" && encoded.length === 2) {
      if (payload === "-0") return -0;
      if (typeof payload === "number" && Number.isFinite(payload)) return payload;
    }
    if (tag === "blob" && encoded.length === 2 && typeof payload === "string") {
      const prior = loadedBlobs.get(payload) ?? inMemory.get(payload)?.deref();
      if (prior) return prior;
      const row = sql.query("SELECT id, mime, size, bytes FROM blobs WHERE id = ?").get(payload);
      const bytes = row?.bytes;
      if (
        !row ||
        row.id !== payload ||
        typeof row.mime !== "string" ||
        typeof row.size !== "number" ||
        !Number.isSafeInteger(row.size) ||
        row.size < 0 ||
        !(bytes instanceof Uint8Array) ||
        bytes.byteLength !== row.size
      ) {
        throw new Error(`Corrupt native SQLite userFS blob ${payload}`);
      }
      const copied = new ArrayBuffer(bytes.byteLength);
      const fallbackBytes = new Uint8Array(copied);
      fallbackBytes.set(bytes);
      const blob = new Blob([copied], { type: row.mime });
      remember(blob, {
        id: payload,
        mime: row.mime,
        size: row.size,
        bytes: fallbackBytes,
        persisted: true,
      });
      loadedBlobs.set(payload, blob);
      return blob;
    }
    if (tag === "array" && encoded.length === 2 && Array.isArray(payload)) {
      return payload.map((item, index) =>
        decodeValue(sql, item, `${path}[${String(index)}]`, loadedBlobs),
      );
    }
    if (tag === "object" && encoded.length === 2 && Array.isArray(payload)) {
      const result: Record<string, unknown> = {};
      const keys = new Set<string>();
      for (let index = 0; index < payload.length; index++) {
        const entry: unknown = payload[index];
        if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string") {
          throw new Error(`Corrupt native SQLite userFS object entry at ${path}[${String(index)}]`);
        }
        const key = entry[0];
        const child: unknown = entry[1];
        if (keys.has(key)) throw new Error(`Duplicate native SQLite userFS key ${key} at ${path}`);
        keys.add(key);
        defineValue(result, key, decodeValue(sql, child, `${path}.${key}`, loadedBlobs));
      }
      return result;
    }
    throw new Error(`Corrupt native SQLite userFS value at ${path}`);
  };

  const stringifyEncoded = (encoded: EncodedValue) => JSON.stringify(encoded);
  const parseEncoded = (encoded: unknown, label: string) => {
    if (typeof encoded !== "string") throw new Error(`Corrupt native SQLite userFS ${label} JSON`);
    try {
      return JSON.parse(encoded) as unknown;
    } catch (error) {
      throw new Error(`Corrupt native SQLite userFS ${label} JSON`, { cause: error });
    }
  };

  const encodeRecord = (record: UserRecord) => {
    validateRecord(record);
    const extras: Record<string, unknown> = {};
    for (const key of Object.keys(record)) {
      if (!RECORD_INVARIANTS.has(key)) defineValue(extras, key, record[key]);
    }
    const blobs = new Map<string, BlobProvenance>();
    const payload = stringifyEncoded(encodeValue(extras, "$record", new WeakSet(), blobs));
    return { payload, blobs };
  };

  const decodeRecord = (sql: SqliteDatabase, row: SqliteRow): UserRecord => {
    const decoded = decodeValue(
      sql,
      parseEncoded(row.payload, `record ${String(row.id)}`),
      `$record:${String(row.id)}`,
      new Map(),
    );
    if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
      throw new Error(`Corrupt native SQLite userFS record payload ${String(row.id)}`);
    }
    const extras = decoded as Record<string, unknown>;
    for (const key of RECORD_INVARIANTS) {
      if (Object.hasOwn(extras, key)) {
        throw new Error(`Corrupt native SQLite userFS invariant ${key} in ${String(row.id)}`);
      }
    }
    return validateRecord({
      ...extras,
      id: row.id,
      parentId: row.parent_id,
      name: row.name,
      type: row.type,
      modifiedAt: row.modified_at,
    });
  };

  const encodeSnapshot = (snapshot: UserRecord) => {
    validateRecord(snapshot);
    const blobs = new Map<string, BlobProvenance>();
    const encoded = encodeValue(snapshot, "$snapshot", new WeakSet(), blobs);
    return { snapshot: stringifyEncoded(encoded), blobs };
  };

  const decodeHistory = (encoded: unknown): Pick<VersionRow, "session" | "reason" | "label"> => {
    if (typeof encoded !== "string") throw new Error("Corrupt version history");
    const raw: unknown = JSON.parse(encoded);
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw new Error("Corrupt version history");
    const row = raw as Record<string, unknown>;
    const session =
      row.session === undefined || row.session === null
        ? row.session
        : validateString(row.session, "version session");
    const label =
      row.label === undefined || row.label === null
        ? row.label
        : validateString(row.label, "version label");
    const reason = row.reason;
    if (
      reason !== undefined &&
      (typeof reason !== "string" ||
        !["burst", "open", "close", "checkpoint", "rename", "restore", "legacy"].includes(reason))
    )
      throw new Error("Corrupt version reason");
    return { session, reason, label };
  };

  const decodeVersion = (sql: SqliteDatabase, row: SqliteRow): VersionRow => {
    const snapshot = validateRecord(
      decodeValue(
        sql,
        parseEncoded(row.snapshot, `version ${String(row.vid)}`),
        `$version:${String(row.vid)}`,
        new Map(),
      ),
    );
    return {
      ...decodeHistory(row.history),
      vid: validateSafeNonnegativeInteger(row.vid, "version id"),
      recordId: validateString(row.record_id, "version record id", { empty: false }),
      ts: validateFiniteNumber(row.ts, "version timestamp"),
      size: validateSafeNonnegativeInteger(row.size, "version size"),
      snapshot,
    };
  };

  const storeBlobs = (
    sql: SqliteDatabase,
    blobs: Map<string, BlobProvenance>,
    persistedAfterCommit: Set<BlobProvenance>,
  ) => {
    const insert = sql.query(
      "INSERT INTO blobs(id, mime, size, bytes) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING",
    );
    const readMetadata = sql.query("SELECT id, mime, size FROM blobs WHERE id = ?");
    const readBytes = sql.query("SELECT bytes FROM blobs WHERE id = ?");
    for (const provenance of blobs.values()) {
      let row = readMetadata.get(provenance.id);
      if (!row) {
        const inserted = insert.run(
          provenance.id,
          provenance.mime,
          provenance.size,
          provenance.bytes,
        );
        if (inserted.changes !== 1) {
          throw new Error(`Native SQLite userFS could not restore blob: ${provenance.id}`);
        }
        row = readMetadata.get(provenance.id);
      }
      if (!row || row.mime !== provenance.mime || row.size !== provenance.size) {
        throw new Error(`Native SQLite userFS blob identity mismatch: ${provenance.id}`);
      }
      if (!provenance.persisted) {
        const bytes = readBytes.get(provenance.id)?.bytes;
        if (
          !(bytes instanceof Uint8Array) ||
          bytes.byteLength !== provenance.bytes.byteLength ||
          bytes.some((byte, index) => byte !== provenance.bytes[index])
        ) {
          throw new Error(`Native SQLite userFS blob collision: ${provenance.id}`);
        }
      }
      persistedAfterCommit.add(provenance);
    }
  };

  // It reads the links once: they are not indexed by blob, so asking for each blob
  // would read all of them each time. And it is done once, at the end of a
  // transaction that let go of any: a folder is deleted a record at a time.
  let blobsLetGo = false;
  const collectUnreferencedBlobs = (sql: SqliteDatabase) => {
    if (!blobsLetGo) return;
    blobsLetGo = false;
    sql.exec(`
      DELETE FROM blobs
      WHERE id NOT IN (SELECT blob_id FROM record_blobs)
        AND id NOT IN (SELECT blob_id FROM version_blobs)
    `);
  };

  const readRecordRow = (sql: SqliteDatabase, id: string) =>
    sql
      .query("SELECT id, parent_id, name, type, modified_at, payload FROM records WHERE id = ?")
      .get(id);

  const createLedger = (
    sql: SqliteDatabase,
    assertActive: () => void,
    persisted?: Set<BlobProvenance>,
  ): LedgerStore => {
    const write = () => {
      assertActive();
      if (!persisted) throw new Error("Readonly transaction");
      return createWriteTransaction(sql, assertActive, persisted);
    };
    function readJson(
      table: "version_state",
      key: "record_id",
      id: string,
    ): RecordVersionState | undefined;
    function readJson(table: "sessions", key: "sid", id: string): SessionRow | undefined;
    function readJson(
      table: "version_state" | "sessions",
      key: "record_id" | "sid",
      id: string,
    ): RecordVersionState | SessionRow | undefined {
      assertActive();
      const row = sql.query(`SELECT payload FROM ${table} WHERE ${key} = ?`).get(id);
      // These closed tables contain the exact models authored by putState and
      // putSession below; retain the existing parse failure and metadata shape.
      return row
        ? (parseEncoded(row.payload, `${table} ${id}`) as RecordVersionState | SessionRow)
        : undefined;
    }
    return {
      newId: () => {
        assertActive();
        return crypto.randomUUID();
      },
      getState: (id) => promiseFrom(() => readJson("version_state", "record_id", id)),
      putState: (row) => {
        return promiseFrom(() => {
          write();
          sql
            .query(
              "INSERT INTO version_state(record_id,payload) VALUES (?,?) ON CONFLICT(record_id) DO UPDATE SET payload=excluded.payload",
            )
            .run(row.recordId, JSON.stringify(row));
        });
      },
      addVersion: (row) => write().addVersionSnapshot(row as Omit<VersionRow, "vid">),
      getVersion: async (vid) =>
        (await createReadTransaction(sql, assertActive).getVersion(vid)) ?? undefined,
      putVersion: (row) => {
        return promiseFrom(() => {
          write();
          sql
            .query("UPDATE versions SET history=? WHERE vid=?")
            .run(
              JSON.stringify({ session: row.session, reason: row.reason, label: row.label }),
              row.vid,
            );
        });
      },
      deleteVersion: (vid) => write().deleteVersion(vid),
      versionMeta: (id) => {
        return promiseFrom(() => {
          assertActive();
          // Retention never needs snapshot payloads or Blob materialization.
          const rows = sql
            .query("SELECT vid,ts,size,history FROM versions WHERE record_id=? ORDER BY vid")
            .all(id) as Pick<VersionSqlRow, "vid" | "ts" | "size" | "history">[];
          return rows.map((row) => ({
            vid: row.vid,
            ts: row.ts,
            size: row.size,
            ...decodeHistory(row.history),
          }));
        });
      },
      getSession: (sid) => promiseFrom(() => readJson("sessions", "sid", sid)),
      putSession: (row) => {
        return promiseFrom(() => {
          write();
          sql
            .query(
              "INSERT INTO sessions(sid,record_id,payload) VALUES (?,?,?) ON CONFLICT(sid) DO UPDATE SET payload=excluded.payload",
            )
            .run(row.sid, row.recordId, JSON.stringify(row));
        });
      },
      deleteSession: (sid) => {
        return promiseFrom(() => {
          write();
          sql.query("DELETE FROM sessions WHERE sid=?").run(sid);
        });
      },
      sessionsOf: (id) => {
        return promiseFrom(() => {
          assertActive();
          return (
            sql.query("SELECT payload FROM sessions WHERE record_id=?").all(id) as {
              payload: string;
            }[]
          ).map((r) => JSON.parse(r.payload) as SessionRow);
        });
      },
    };
  };

  const createReadTransaction = (
    sql: SqliteDatabase,
    assertActive: () => void,
    persisted?: Set<BlobProvenance>,
  ): UserFsReadTransaction => ({
    ledger: createLedger(sql, assertActive, persisted),
    allRecordHeaders: () => {
      return promiseFrom(() => {
        assertActive();
        return (
          sql
            .query("SELECT id, parent_id, name, type, modified_at FROM records ORDER BY id")
            .all() as {
            id: string;
            parent_id: string | null;
            name: string;
            type: string;
            modified_at: number;
          }[]
        ).map((row) => ({
          id: row.id,
          parentId: row.parent_id,
          name: row.name,
          type: row.type,
          modifiedAt: row.modified_at,
        }));
      });
    },
    allVersionIds: () => {
      return promiseFrom(() => {
        assertActive();
        return (sql.query("SELECT vid FROM versions ORDER BY vid").all() as { vid: number }[]).map(
          (row) => row.vid,
        );
      });
    },
    allVersionStates: () => {
      return promiseFrom(() => {
        assertActive();
        return (
          sql.query("SELECT payload FROM version_state ORDER BY record_id").all() as {
            payload: string;
          }[]
        ).map((row) => JSON.parse(row.payload) as RecordVersionState);
      });
    },
    allSessions: () => {
      return promiseFrom(() => {
        assertActive();
        return (sql.query("SELECT payload FROM sessions").all() as { payload: string }[]).map(
          (r) => JSON.parse(r.payload) as SessionRow,
        );
      });
    },
    versionSizes: () => {
      return promiseFrom(() => {
        assertActive();
        const blobs = new Map<number, { hash: string; bytes: number }[]>();
        // (A blob the file as it is has too takes nothing for its version.)
        for (const row of sql
          .query(
            `SELECT vid, id, size FROM version_blobs JOIN blobs ON id = blob_id
             WHERE id NOT IN (SELECT blob_id FROM record_blobs)`,
          )
          .all() as { vid: number; id: string; size: number }[]) {
          const parts = blobs.get(row.vid) ?? [];
          parts.push({ hash: row.id, bytes: row.size });
          blobs.set(row.vid, parts);
        }
        const rows = sql
          .query("SELECT vid, record_id, length(snapshot) AS bytes, history FROM versions")
          .all() as { vid: number; record_id: string; bytes: number; history: string }[];
        return rows.map((row) => ({
          recordId: row.record_id,
          named: !!(JSON.parse(row.history) as { label?: string | null }).label,
          parts: [
            { hash: `version ${String(row.vid)}`, bytes: row.bytes },
            ...(blobs.get(row.vid) ?? []),
          ],
        }));
      });
    },
    getRecord(id) {
      return promiseFrom(() => {
        assertActive();
        const row = readRecordRow(sql, id);
        return row ? decodeRecord(sql, row) : null;
      });
    },
    getChild(parentId, name) {
      return promiseFrom(() => {
        assertActive();
        const row = sql
          .query(
            `SELECT id, parent_id, name, type, modified_at, payload
           FROM records WHERE parent_id IS ? AND name = ? ORDER BY id LIMIT 1`,
          )
          .get(parentId, name);
        return row ? decodeRecord(sql, row) : null;
      });
    },
    listChildren(parentId) {
      return promiseFrom(() => {
        assertActive();
        return sql
          .query(
            `SELECT id, parent_id, name, type, modified_at, payload
             FROM records WHERE parent_id = ? ORDER BY id`,
          )
          .all(parentId)
          .map((row) => decodeRecord(sql, row));
      });
    },
    getVersion(vid) {
      return promiseFrom(() => {
        assertActive();
        const row = sql
          .query("SELECT vid, record_id, ts, size, snapshot, history FROM versions WHERE vid = ?")
          .get(vid);
        return row ? decodeVersion(sql, row) : null;
      });
    },
    listVersions(recordId) {
      return promiseFrom(() => {
        assertActive();
        return sql
          .query(
            `SELECT vid, record_id, ts, size, snapshot, history
             FROM versions WHERE record_id = ? ORDER BY vid`,
          )
          .all(recordId)
          .map((row) => decodeVersion(sql, row));
      });
    },
  });

  const createWriteTransaction = (
    sql: SqliteDatabase,
    assertActive: () => void,
    persistedAfterCommit: Set<BlobProvenance>,
  ): UserFsWriteTransaction & { importVersionSnapshot(input: VersionRow): Promise<void> } => {
    const read = createReadTransaction(sql, assertActive, persistedAfterCommit);
    const writeVersion = (input: Omit<VersionRow, "vid">, importedVid?: number) => {
      assertActive();
      validateString(input.recordId, "version record id", { empty: false });
      validateFiniteNumber(input.ts, "version timestamp");
      validateSafeNonnegativeInteger(input.size, "version size");
      if (importedVid !== undefined) {
        validateSafeNonnegativeInteger(importedVid, "version id");
        if (importedVid === 0) throw new TypeError("Imported version id must be positive");
        if (input.snapshot.id !== input.recordId) {
          throw new TypeError("Imported version snapshot record id does not match");
        }
      }
      const encoded = encodeSnapshot(input.snapshot);
      const history = JSON.stringify({
        session: input.session,
        reason: input.reason,
        label: input.label,
      });
      decodeHistory(history);
      storeBlobs(sql, encoded.blobs, persistedAfterCommit);
      const result =
        importedVid === undefined
          ? sql
              .query(
                "INSERT INTO versions(record_id, ts, size, snapshot, history) VALUES (?, ?, ?, ?, ?)",
              )
              .run(input.recordId, input.ts, input.size, encoded.snapshot, history)
          : sql
              .query(
                "INSERT INTO versions(vid, record_id, ts, size, snapshot, history) VALUES (?, ?, ?, ?, ?, ?)",
              )
              .run(importedVid, input.recordId, input.ts, input.size, encoded.snapshot, history);
      const vid = importedVid ?? Number(result.lastInsertRowid);
      validateSafeNonnegativeInteger(vid, "version id");
      const link = sql.query("INSERT INTO version_blobs(vid, blob_id) VALUES (?, ?)");
      for (const blobId of encoded.blobs.keys()) link.run(vid, blobId);
      return vid;
    };
    return {
      ...read,
      putRecord(record) {
        return promiseFrom(() => {
          assertActive();
          const encoded = encodeRecord(record);
          storeBlobs(sql, encoded.blobs, persistedAfterCommit);
          sql
            .query(
              `INSERT INTO records(id, parent_id, name, type, modified_at, payload)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               parent_id = excluded.parent_id,
               name = excluded.name,
               type = excluded.type,
               modified_at = excluded.modified_at,
               payload = excluded.payload`,
            )
            .run(
              record.id,
              record.parentId,
              record.name,
              record.type,
              record.modifiedAt,
              encoded.payload,
            );
          const linked = new Set(
            sql
              .query("SELECT blob_id FROM record_blobs WHERE record_id = ?")
              .all(record.id)
              .map((row) => row.blob_id as string),
          );
          const link = sql.query("INSERT INTO record_blobs(record_id, blob_id) VALUES (?, ?)");
          for (const blobId of encoded.blobs.keys())
            if (!linked.delete(blobId)) link.run(record.id, blobId);
          const unlink = sql.query("DELETE FROM record_blobs WHERE record_id = ? AND blob_id = ?");
          for (const blobId of linked) unlink.run(record.id, blobId);
          if (linked.size > 0) blobsLetGo = true;
          return record;
        });
      },
      deleteRecord(id) {
        return promiseFrom(() => {
          assertActive();
          sql.query("DELETE FROM records WHERE id = ?").run(id);
          blobsLetGo = true;
        });
      },
      addVersionSnapshot(input) {
        return promiseFrom(() => {
          return writeVersion(input);
        });
      },
      importVersionSnapshot(input) {
        return promiseFrom(() => {
          writeVersion(input, input.vid);
        });
      },
      deleteVersion(vid) {
        return promiseFrom(() => {
          assertActive();
          validateSafeNonnegativeInteger(vid, "version id");
          sql.query("DELETE FROM versions WHERE vid = ?").run(vid);
          blobsLetGo = true;
        });
      },
      purgeVersions(recordId) {
        return promiseFrom(() => {
          assertActive();
          validateString(recordId, "version record id", { empty: false });
          sql.query("DELETE FROM versions WHERE record_id = ?").run(recordId);
          sql.query("DELETE FROM sessions WHERE record_id = ?").run(recordId);
          sql.query("DELETE FROM version_state WHERE record_id = ?").run(recordId);
          blobsLetGo = true;
        });
      },
    };
  };

  const prepareInput = async (input: object) => {
    assertNotDisposed();
    const captured = capturePrepared(input, "$input", new WeakSet());
    const prepared = await materializePrepared(captured, new WeakMap());
    assertNotDisposed();
    if (!prepared || typeof prepared !== "object" || Array.isArray(prepared)) {
      throw new TypeError("Native SQLite userFS input must be a plain object");
    }
    return prepared as Record<string, unknown>;
  };

  return {
    name: `sqlite:${databasePath}`,
    databasePath,
    ownerId: owner.id,
    aliveOwners: () =>
      enqueue(queue, async () => {
        const sql = await openDatabase();
        const rows = sql
          .query(
            "SELECT DISTINCT json_extract(payload, '$.tab') AS owner FROM sessions WHERE json_extract(payload, '$.endedAt') IS NULL",
          )
          .all() as { owner: string | null }[];
        return owner.alive(rows.flatMap((row) => (row.owner ? [row.owner] : [])));
      }),
    ready: () =>
      enqueue(queue, async () => {
        const sql = await openDatabase();
        const row = readRecordRow(sql, USER_FS_ROOT_ID);
        if (!row) {
          const rootRecord: UserRecord = {
            id: USER_FS_ROOT_ID,
            parentId: null,
            name: "",
            type: "folder",
            modifiedAt: Date.now(),
          };
          const encoded = encodeRecord(rootRecord);
          sql
            .query(
              // Another program may have made it since.
              "INSERT INTO records(id, parent_id, name, type, modified_at, payload) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING",
            )
            .run(
              rootRecord.id,
              rootRecord.parentId,
              rootRecord.name,
              rootRecord.type,
              rootRecord.modifiedAt,
              encoded.payload,
            );
        } else {
          validateRecord(decodeRecord(sql, row));
        }
      }).catch((error: unknown) => {
        throw named(error, host);
      }),
    prepareInput,
    read: (operation) =>
      transact(
        queue,
        host,
        openDatabase,
        false,
        // A readonly ledger must not receive the write transaction's Blob set.
        (sql, assertActive) => createReadTransaction(sql, assertActive),
        operation,
      ),
    write: (operation) =>
      transact(
        queue,
        host,
        openDatabase,
        true,
        (sql, assertActive, persisted) => {
          blobsLetGo = false; // by one that was taken back
          return { sql, tx: createWriteTransaction(sql, assertActive, persisted) };
        },
        async ({ sql, tx }) => {
          const result = await operation(tx);
          collectUnreferencedBlobs(sql);
          return result;
        },
      ),
    async importVersionSnapshot(input) {
      const prepared = await prepareInput({ snapshot: input.snapshot });
      const snapshot = prepared.snapshot as UserRecord;
      await transact(queue, host, openDatabase, true, createWriteTransaction, (transaction) =>
        transaction.importVersionSnapshot({ ...input, snapshot }),
      );
    },
    dispose() {
      if (disposePromise) return disposePromise;
      queue.disposed = true;
      disposePromise = queue.tail.then(async () => {
        try {
          database?.close();
        } finally {
          database = null;
          await owner.dispose();
        }
      });
      return disposePromise;
    },
  };
}

export function createSqliteUserFs(options: { rootDirectory: string; host: SqliteFileHost }) {
  return { ...createUserFs({ storage: createSqliteUserFsStorage(options) }), keepsParts: true };
}
