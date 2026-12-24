// The real-file backend's private records (#2558, docs/yorefs-storage.md
// "Native binding and volume capability"): what a real file cannot carry
// itself, kept by Yore beside it.
//
// A record names one file by its volume and inode, verified by its birth
// time where the host reports one, and holds:
// - `id`: the document identity persisted for it. A save replaces a file's
//   inode, so a document that must keep its id across saves (and across
//   restarts) has it recorded here; the record moves to each new inode. An
//   id is given back only to the same inode born at the same time: never by
//   path, and never by an attribute, which a copy or a download can carry.
// - `fields`: the Yore display fields (icon, desktop position) of a file on a
//   volume that keeps no attributes.
// - `path`: where the file was last known to be, for finding it again when
//   its volume's device number changed (a remount).
// - `receipt`: fields that vouch for the file's content (an installed disc's
//   package version and checksum), with the size and modified time the file
//   had when they were given. They are kept only here, never in an attribute
//   a copy could carry, and count only while the file still has that size
//   and time: a file rewritten in place loses them.
//
// Several standalone apps share one store at once, each from its own process,
// so the shipped store is SQLite in WAL mode with a busy timeout
// (`createSqliteRealFileRecords`). Every call reads through: nothing is
// cached, so one app sees another's saves. Tests and hosts without a store
// use the in-memory one, whose records last as long as the process.
import type { SqliteDatabase, SqliteFileHost, SqliteRow } from "./backends/sqlite-host.ts";

export interface RealFileRecord {
  readonly device: number;
  readonly inode: number;
  /** The file's birth time (ms since 1970), or null where the host reports
   *  none. Tells the file from a later one given the same inode. */
  readonly createdAt: number | null;
  /** Where the file was last known to be. */
  readonly path: string;
  /** The document identity persisted for the file, if any. */
  readonly id: string | null;
  /** Display fields kept here because the file's volume keeps no attributes. */
  readonly fields: Readonly<Record<string, unknown>> | null;
  /** Fields that vouch for the file's content, or null. */
  readonly receipt: RealFileReceipt | null;
}

/** Fields given for a file's content as it was: its size and modified time
 *  then. */
export interface RealFileReceipt {
  readonly size: number;
  readonly modifiedAt: number;
  readonly fields: Readonly<Record<string, unknown>>;
}

export interface RealFileRecords {
  /** The record for an inode. */
  at(device: number, inode: number): RealFileRecord | null;
  /** The records last known at `path` (normally none or one). */
  atPath(path: string): RealFileRecord[];
  /** The record holding a persisted id. */
  byId(id: string): RealFileRecord | null;
  /** Stores `record`, replacing the inode's record and any other record that
   *  held its id: an id is held by one file. A record with neither an id nor
   *  fields is removed instead. */
  put(record: RealFileRecord): void;
  remove(device: number, inode: number): void;
  /** `from` and everything under it is now at `to`. */
  movePaths(from: string, to: string): void;
  /** The folders that hold a part of a copy nobody wants any more, and could not
   *  be removed. */
  unfinished(): string[];
  setUnfinished(path: string, isThere: boolean): void;
  close(): void;
}

function isEmpty(record: RealFileRecord): boolean {
  return (
    record.id === null &&
    (record.fields === null || !Object.keys(record.fields).length) &&
    record.receipt === null
  );
}

function under(path: string, folder: string): boolean {
  return path === folder || path.startsWith(`${folder}/`);
}

/** Records in memory, for tests and for hosts that bind no store. */
export function createMemoryRealFileRecords(): RealFileRecords {
  const rows = new Map<string, RealFileRecord>();
  const unfinished = new Set<string>();
  const key = (device: number, inode: number) => `${String(device)}:${String(inode)}`;
  const records: RealFileRecords = {
    at: (device, inode) => rows.get(key(device, inode)) ?? null,
    atPath: (path) => [...rows.values()].filter((row) => row.path === path),
    byId: (id) => [...rows.values()].find((row) => row.id === id) ?? null,
    put(record) {
      if (record.id !== null)
        for (const [held, row] of rows) if (row.id === record.id) rows.delete(held);
      if (isEmpty(record)) rows.delete(key(record.device, record.inode));
      else rows.set(key(record.device, record.inode), { ...record });
    },
    remove(device, inode) {
      rows.delete(key(device, inode));
    },
    movePaths(from, to) {
      for (const [held, row] of rows)
        if (under(row.path, from))
          rows.set(held, { ...row, path: to + row.path.slice(from.length) });
      for (const path of [...unfinished])
        if (under(path, from)) {
          unfinished.delete(path);
          unfinished.add(to + path.slice(from.length));
        }
    },
    unfinished: () => [...unfinished],
    setUnfinished(path, isThere) {
      if (isThere) unfinished.add(path);
      else unfinished.delete(path);
    },
    close() {
      rows.clear();
      unfinished.clear();
    },
  };
  return records;
}

const BUSY_TIMEOUT_MS = 5000;
const INIT_TIMEOUT_MS = 5000;
const SCHEMA = `CREATE TABLE IF NOT EXISTS real_files (
  device INTEGER NOT NULL,
  inode INTEGER NOT NULL,
  created_at REAL,
  path TEXT NOT NULL,
  id TEXT UNIQUE,
  fields TEXT,
  receipt TEXT,
  PRIMARY KEY (device, inode)
);
CREATE INDEX IF NOT EXISTS real_files_path ON real_files(path);
CREATE TABLE IF NOT EXISTS unfinished_copies (path TEXT PRIMARY KEY);`;

/** A stored receipt, or null when there is none or it is not one. */
function parseReceipt(text: unknown): RealFileReceipt | null {
  if (typeof text !== "string") return null;
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { size, modifiedAt, fields } = value as Record<string, unknown>;
  if (typeof size !== "number" || typeof modifiedAt !== "number") return null;
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) return null;
  return { size, modifiedAt, fields: fields as Record<string, unknown> };
}

function rowRecord(row: SqliteRow | null): RealFileRecord | null {
  if (!row) return null;
  const { device, inode, created_at: createdAt, path, id, fields, receipt } = row;
  if (typeof path !== "string") throw new TypeError("Invalid real-file record");
  let parsed: unknown = null;
  if (typeof fields === "string") parsed = JSON.parse(fields);
  return {
    device: Number(device),
    inode: Number(inode),
    createdAt: createdAt === null ? null : Number(createdAt),
    path,
    id: typeof id === "string" ? id : null,
    fields:
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null,
    receipt: parseReceipt(receipt),
  };
}

/** A store made before receipts has no column for them. Another process
 *  opening the same store may add it first. */
function addReceiptColumn(database: SqliteDatabase): void {
  const has = () =>
    database
      .query("PRAGMA table_info(real_files)")
      .all()
      .some((column) => column.name === "receipt");
  if (has()) return;
  try {
    database.exec("ALTER TABLE real_files ADD COLUMN receipt TEXT");
  } catch (error) {
    if (!has()) throw error;
  }
}

/** WAL mode and the schema. Openers in several processes can collide while
 *  promoting the lock that switches to WAL, which SQLite reports at once
 *  instead of waiting: retry for a while. */
function initialize(database: SqliteDatabase, host: SqliteFileHost): void {
  const deadline = performance.now() + INIT_TIMEOUT_MS;
  let sleeper: Int32Array | undefined;
  for (;;) {
    try {
      const mode = database.query("PRAGMA journal_mode=WAL").get()?.journal_mode;
      if (mode !== "wal" && mode !== "memory")
        throw new Error(`Could not enable WAL mode (received ${String(mode)})`);
      database.exec(SCHEMA);
      addReceiptColumn(database);
      return;
    } catch (error) {
      if (!host.isBusy(error) || performance.now() >= deadline) throw error;
    }
    sleeper ??= new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(sleeper, 0, 0, 10);
  }
}

/** The records in a SQLite database at `path`, shared by every process that
 *  opens it. */
export function createSqliteRealFileRecords(path: string, host: SqliteFileHost): RealFileRecords {
  const database = host.open(path, { create: true });
  try {
    database.exec(`PRAGMA busy_timeout=${String(BUSY_TIMEOUT_MS)}`);
    initialize(database, host);
  } catch (error) {
    database.close();
    throw error;
  }
  const columns = "device, inode, created_at, path, id, fields, receipt";
  const at = database.query(`SELECT ${columns} FROM real_files WHERE device = ? AND inode = ?`);
  const atPath = database.query(`SELECT ${columns} FROM real_files WHERE path = ?`);
  const byId = database.query(`SELECT ${columns} FROM real_files WHERE id = ?`);
  // REPLACE removes both the inode's row and any row holding the same id.
  const put = database.query(
    `INSERT OR REPLACE INTO real_files (${columns}) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const remove = database.query("DELETE FROM real_files WHERE device = ? AND inode = ?");
  const [movePaths, moveUnfinished] = ["real_files", "unfinished_copies"].map((table) =>
    database.query(
      `UPDATE OR REPLACE ${table} SET path = ? || substr(path, ?)
       WHERE path = ? OR substr(path, 1, ?) = ?`,
    ),
  );
  const unfinished = database.query("SELECT path FROM unfinished_copies");
  const addUnfinished = database.query("INSERT OR IGNORE INTO unfinished_copies VALUES (?)");
  const removeUnfinished = database.query("DELETE FROM unfinished_copies WHERE path = ?");
  let closed = false;
  const live = () => {
    if (closed) throw new Error("Real-file records are closed");
  };
  return {
    at(device, inode) {
      live();
      return rowRecord(at.get(device, inode));
    },
    atPath(where) {
      live();
      return atPath.all(where).flatMap((row) => rowRecord(row) ?? []);
    },
    byId(id) {
      live();
      return rowRecord(byId.get(id));
    },
    put(record) {
      live();
      if (isEmpty(record)) {
        remove.run(record.device, record.inode);
        return;
      }
      put.run(
        record.device,
        record.inode,
        record.createdAt,
        record.path,
        record.id,
        record.fields && Object.keys(record.fields).length ? JSON.stringify(record.fields) : null,
        record.receipt ? JSON.stringify(record.receipt) : null,
      );
    },
    remove(device, inode) {
      live();
      remove.run(device, inode);
    },
    movePaths(from, to) {
      live();
      const prefix = `${from}/`;
      for (const query of [movePaths, moveUnfinished])
        query?.run(to, from.length + 1, from, prefix.length, prefix);
    },
    unfinished() {
      live();
      return unfinished.all().flatMap(({ path: at }) => (typeof at === "string" ? at : []));
    },
    setUnfinished(where, isThere) {
      live();
      (isThere ? addUnfinished : removeUnfinished).run(where);
    },
    close() {
      if (closed) return;
      closed = true;
      database.close();
    },
  };
}
