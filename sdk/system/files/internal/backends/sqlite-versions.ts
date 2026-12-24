// The versions of real files in one SQLite database, which every Yore program
// of this user opens (version-store.ts is the contract).
//
// A version's content is a list of chunks (chunk-codec.ts); a chunk is stored
// once, whichever versions of whichever files have it, and goes with the last
// of them. A version is made first and its content is written after, in small
// transactions, so no program waits long for another: until the last of it is
// there the row carries its program (`owner`) and is not listed.
//
// A version that is a clone of the file has the clone's name instead, and what
// the clone was last found to hold. The clone is deleted once the version is.
//
// What the user deletes is really gone: a deleted row is overwritten
// (`secure_delete`), and the pages it left are given back to the disk
// (`auto_vacuum`, `giveBack`).

import { createSqliteOwner } from "./sqlite-owner.ts";
import type { SqliteDatabase, SqliteFileHost, SqliteRow, SqliteValue } from "./sqlite-host.ts";
import type { EncodedChunk } from "../chunk-codec.ts";
import type { LedgerRecord, LedgerVersion } from "../version-ledger.ts";
import type { ChunkRef } from "../version-pack.ts";
import type { RealFileClones } from "../../../../platform/real-file-clones.ts";
import type { RealFileVersionStore, VersionedFile, VersionTransaction } from "../version-store.ts";
import type { PruneRow, RecordVersionState, SessionRow } from "../versions-policy.ts";

const SCHEMA_VERSION = 4;
const SCHEMA = `
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY, path TEXT NOT NULL, device INTEGER NOT NULL, signature TEXT NOT NULL,
  let_go REAL, gone REAL, gone_day INTEGER, told INTEGER);
CREATE INDEX IF NOT EXISTS files_path ON files(path);
CREATE TABLE IF NOT EXISTS versions (
  vid INTEGER PRIMARY KEY AUTOINCREMENT, record_id TEXT NOT NULL, ts REAL NOT NULL,
  size INTEGER NOT NULL, snapshot TEXT NOT NULL, session TEXT, reason TEXT, label TEXT, owner TEXT,
  clone TEXT, held INTEGER);
CREATE INDEX IF NOT EXISTS versions_record ON versions(record_id);
CREATE TABLE IF NOT EXISTS version_chunks (
  vid INTEGER NOT NULL, n INTEGER NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (vid, n)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS version_chunks_hash ON version_chunks(hash);
CREATE TABLE IF NOT EXISTS chunks (
  hash TEXT PRIMARY KEY, bytes INTEGER NOT NULL, enc TEXT NOT NULL, data BLOB NOT NULL);
CREATE INDEX IF NOT EXISTS chunks_bytes ON chunks(bytes);
CREATE TABLE IF NOT EXISTS version_state (record_id TEXT PRIMARY KEY, payload TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS days (n INTEGER PRIMARY KEY, day INTEGER NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS notes (name TEXT PRIMARY KEY) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS sessions (
  sid TEXT PRIMARY KEY, record_id TEXT NOT NULL, ended INTEGER NOT NULL, payload TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS sessions_record ON sessions(record_id);`;

/** `days` has each day on which Yore ran once, in the order they were first
 *  seen; a file that is gone, the last of them at that time. */
const FILES = `SELECT files.*,
  (SELECT COUNT(*) FROM days WHERE n > files.gone_day) AS gone_days FROM files`;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The pages given back at once: about 4 MB. */
const GIVE_BACK_PAGES = 1000;

/** How long a transaction waits for another program's, in all. */
const BUSY_MS = 10_000;

const text = (value: SqliteValue | undefined): string => (typeof value === "string" ? value : "");
const textOrNull = (value: SqliteValue | undefined): string | null =>
  typeof value === "string" ? value : null;

function fileOf(row: SqliteRow): VersionedFile {
  return {
    id: text(row.id),
    path: text(row.path),
    device: Number(row.device),
    signature: text(row.signature),
    letGoAt: row.let_go === null ? null : Number(row.let_go),
    goneAt: row.gone === null ? null : Number(row.gone),
    goneDays: Number(row.gone_days),
  };
}

function versionOf(row: SqliteRow): LedgerVersion {
  return {
    vid: Number(row.vid),
    recordId: text(row.record_id),
    ts: Number(row.ts),
    size: Number(row.size),
    snapshot: JSON.parse(text(row.snapshot)) as LedgerRecord,
    session: textOrNull(row.session),
    reason: textOrNull(row.reason) ?? "legacy",
    label: textOrNull(row.label),
  };
}

function sessionOf(row: SqliteRow): SessionRow {
  // The file may have another id since (`rename`): the column says which.
  return { ...(JSON.parse(text(row.payload)) as SessionRow), recordId: text(row.record_id) };
}

/** The paths at `path` and in it, as a WHERE clause and its bindings. */
function under(path: string): [string, SqliteValue[]] {
  const prefix = `${path}/`;
  return ["(path = ? OR substr(path, 1, ?) = ?)", [path, prefix.length, prefix]];
}

/** Whether a version is a clone of just what its file holds now. */
const LIVE = `(clone IS NOT NULL AND EXISTS (SELECT 1 FROM version_state state
  WHERE state.record_id = versions.record_id
    AND json_extract(state.payload, '$.capturedVid') = versions.vid
    AND json_extract(state.payload, '$.capturedRev') = json_extract(state.payload, '$.rev')))`;

/** What a version that is a clone is made of. */
const clonePart = (row: SqliteRow): ChunkRef[] =>
  row.clone === null ? [] : [{ hash: `clone:${text(row.clone)}`, bytes: Number(row.held) }];

/** `deleted` hears of each clone whose version goes. */
function transactionOf(
  sql: SqliteDatabase,
  owner: string,
  deleted: (clone: string) => void,
): VersionTransaction {
  const added: number[] = [];
  const run = (statement: string, ...bindings: SqliteValue[]) =>
    sql.query(statement).run(...bindings);
  const all = (statement: string, ...bindings: SqliteValue[]) =>
    sql.query(statement).all(...bindings);
  const get = (statement: string, ...bindings: SqliteValue[]) =>
    sql.query(statement).get(...bindings);

  function stateOf(recordId: string): RecordVersionState | undefined {
    const row = get("SELECT payload FROM version_state WHERE record_id = ?", recordId);
    // The file may have another id since (`rename`): the column says which.
    return row ? { ...(JSON.parse(text(row.payload)) as RecordVersionState), recordId } : undefined;
  }

  const noted = (name: string) => get("SELECT 1 AS there FROM notes WHERE name = ?", name) !== null;

  function putState(state: RecordVersionState): void {
    run(
      "INSERT OR REPLACE INTO version_state (record_id, payload) VALUES (?, ?)",
      state.recordId,
      JSON.stringify(state),
    );
  }

  /** The bytes only `vid` has are freed with it. */
  function deleteVersion(vid: number): number {
    const freed = get(
      `SELECT COALESCE(SUM(bytes), 0) AS bytes FROM chunks
       WHERE hash IN (SELECT hash FROM version_chunks WHERE vid = ?)
       AND NOT EXISTS (SELECT 1 FROM version_chunks other
                       WHERE other.hash = chunks.hash AND other.vid <> ?)`,
      vid,
      vid,
    );
    const row = get("SELECT record_id, clone, held FROM versions WHERE vid = ?", vid);
    const clone = textOrNull(row?.clone);
    if (clone !== null) deleted(clone);
    // The file as it is may be this version: it is no longer kept.
    const recordId = text(row?.record_id);
    const state = stateOf(recordId);
    if (state?.capturedVid === vid) putState({ ...state, capturedVid: null, capturedRev: -1 });
    run(
      `DELETE FROM chunks WHERE hash IN (SELECT hash FROM version_chunks WHERE vid = ?)
       AND NOT EXISTS (SELECT 1 FROM version_chunks other
                       WHERE other.hash = chunks.hash AND other.vid <> ?)`,
      vid,
      vid,
    );
    run("DELETE FROM version_chunks WHERE vid = ?", vid);
    run("DELETE FROM versions WHERE vid = ?", vid);
    return Number(freed?.bytes) + Number(row?.held ?? 0);
  }

  return {
    added,
    newId: () => crypto.randomUUID(),
    getState: (recordId) => Promise.resolve(stateOf(recordId)),
    putState(state) {
      putState(state);
      return Promise.resolve();
    },
    addVersion(row) {
      const { blob: _bytes, ...snapshot } = row.snapshot;
      const { lastInsertRowid } = run(
        `INSERT INTO versions (record_id, ts, size, snapshot, session, reason, label, owner)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        row.recordId,
        row.ts,
        row.size,
        JSON.stringify(snapshot),
        row.session ?? null,
        row.reason ?? null,
        row.label ?? null,
        owner,
      );
      added.push(Number(lastInsertRowid));
      return Promise.resolve(Number(lastInsertRowid));
    },
    getVersion(vid) {
      const row = get("SELECT * FROM versions WHERE vid = ?", vid);
      return Promise.resolve(row ? versionOf(row) : undefined);
    },
    putVersion(row) {
      // Only what can change: its name.
      run("UPDATE versions SET label = ? WHERE vid = ?", row.label ?? null, row.vid);
      return Promise.resolve();
    },
    deleteVersion(vid) {
      deleteVersion(vid);
      return Promise.resolve();
    },
    versionMeta(recordId) {
      const parts = new Map<number, ChunkRef[]>();
      for (const row of all(
        `SELECT part.vid, part.hash, chunks.bytes FROM version_chunks part
         JOIN versions ON versions.vid = part.vid JOIN chunks ON chunks.hash = part.hash
         WHERE versions.record_id = ?`,
        recordId,
      )) {
        const vid = Number(row.vid);
        const list = parts.get(vid) ?? [];
        list.push({ hash: text(row.hash), bytes: Number(row.bytes) });
        parts.set(vid, list);
      }
      return Promise.resolve(
        all(
          `SELECT vid, ts, size, session, label, owner, clone, held, ${LIVE} AS live
           FROM versions WHERE record_id = ?`,
          recordId,
        ).map(
          (row): PruneRow => ({
            vid: Number(row.vid),
            ts: Number(row.ts),
            size: Number(row.size),
            session: textOrNull(row.session),
            label: textOrNull(row.label),
            parts: parts.get(Number(row.vid)) ?? clonePart(row),
            pending: row.owner !== null,
            live: row.live === 1,
          }),
        ),
      );
    },
    getSession(sid) {
      const row = get("SELECT record_id, payload FROM sessions WHERE sid = ?", sid);
      return Promise.resolve(row ? sessionOf(row) : undefined);
    },
    putSession(row) {
      run(
        "INSERT OR REPLACE INTO sessions (sid, record_id, ended, payload) VALUES (?, ?, ?, ?)",
        row.sid,
        row.recordId,
        row.endedAt === null ? 0 : 1,
        JSON.stringify(row),
      );
      return Promise.resolve();
    },
    deleteSession(sid) {
      run("DELETE FROM sessions WHERE sid = ?", sid);
      return Promise.resolve();
    },
    sessionsOf: (recordId) =>
      Promise.resolve(
        all("SELECT record_id, payload FROM sessions WHERE record_id = ?", recordId).map(sessionOf),
      ),

    file(id) {
      const row = get(`${FILES} WHERE id = ?`, id);
      return row ? fileOf(row) : null;
    },
    files: () => all(FILES).map(fileOf),
    filesAt: (path) => all(`${FILES} WHERE path = ?`, path).map(fileOf),
    putFile({ id, path, device, signature }) {
      run(
        `INSERT INTO files (id, path, device, signature) VALUES (?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           path = excluded.path, device = excluded.device, signature = excluded.signature,
           gone = NULL, gone_day = NULL`,
        id,
        path,
        device,
        signature,
      );
    },
    setPath(id, path) {
      run("UPDATE files SET path = ? WHERE id = ?", path, id);
    },
    setGone(id, at) {
      run("UPDATE files SET gone = ?, gone_day = (SELECT MAX(n) FROM days) WHERE id = ?", at, id);
    },
    ranOn(now) {
      run("INSERT OR IGNORE INTO days (day) VALUES (?)", Math.floor(now / DAY_MS));
      // (An older Yore notes when a file went, and no day.)
      run("UPDATE files SET gone_day = NULL WHERE gone IS NULL AND gone_day IS NOT NULL");
      run(
        `UPDATE files SET gone_day = (SELECT MAX(n) FROM days)
         WHERE gone IS NOT NULL AND gone_day IS NULL`,
      );
    },
    movePaths(from, to) {
      const [where, bindings] = under(from);
      run(
        `UPDATE files SET path = ? || substr(path, ?) WHERE ${where}`,
        to,
        from.length + 1,
        ...bindings,
      );
    },
    forget(ids) {
      let known = false;
      for (const id of ids) {
        if (!get("SELECT 1 AS there FROM files WHERE id = ?", id)) continue;
        known = true;
        for (const { vid } of all("SELECT vid FROM versions WHERE record_id = ?", id))
          deleteVersion(Number(vid));
        run("DELETE FROM sessions WHERE record_id = ?", id);
        run("DELETE FROM version_state WHERE record_id = ?", id);
        run("DELETE FROM files WHERE id = ?", id);
      }
      return known;
    },
    rename(from, to) {
      run("UPDATE versions SET record_id = ? WHERE record_id = ?", to, from);
      run("UPDATE sessions SET record_id = ? WHERE record_id = ?", to, from);
      if (get("SELECT 1 AS there FROM files WHERE id = ?", to)) {
        run("DELETE FROM version_state WHERE record_id = ?", from);
        run("DELETE FROM files WHERE id = ?", from);
        return;
      }
      run("UPDATE OR REPLACE version_state SET record_id = ? WHERE record_id = ?", to, from);
      run("UPDATE files SET id = ?, gone = NULL, gone_day = NULL WHERE id = ?", to, from);
    },
    listVersions: (id) =>
      all("SELECT * FROM versions WHERE record_id = ? AND owner IS NULL", id).map(versionOf),
    hasContent: (vid) =>
      get("SELECT 1 AS there FROM versions WHERE vid = ? AND owner IS NULL", vid) !== null,
    putContent(vid, at, chunks, last) {
      if (!get("SELECT 1 AS there FROM versions WHERE vid = ?", vid)) return false;
      chunks.forEach((chunk, i) => {
        run(
          "INSERT OR IGNORE INTO chunks (hash, bytes, enc, data) VALUES (?, ?, ?, ?)",
          chunk.hash,
          chunk.data.byteLength,
          chunk.enc,
          new Uint8Array(chunk.data),
        );
        run("INSERT INTO version_chunks (vid, n, hash) VALUES (?, ?, ?)", vid, at + i, chunk.hash);
      });
      if (last) run("UPDATE versions SET owner = NULL WHERE vid = ?", vid);
      return true;
    },
    putClone(vid, name) {
      if (!get("SELECT 1 AS there FROM versions WHERE vid = ?", vid)) return false;
      // (It is weighed next. Until then it must not push another one out.)
      run("UPDATE versions SET owner = NULL, clone = ?, held = 0 WHERE vid = ?", name, vid);
      return true;
    },
    cloneOf: (vid) => textOrNull(get("SELECT clone FROM versions WHERE vid = ?", vid)?.clone),
    clones: (id) =>
      all(
        `SELECT vid, clone, size, ts, label FROM versions
         WHERE record_id = ? AND clone IS NOT NULL`,
        id,
      ).map((row) => ({
        vid: Number(row.vid),
        clone: text(row.clone),
        size: Number(row.size),
        ts: Number(row.ts),
        label: textOrNull(row.label),
      })),
    allClones: () =>
      all("SELECT record_id, clone FROM versions WHERE clone IS NOT NULL").map((row) => ({
        clone: text(row.clone),
        recordId: text(row.record_id),
      })),
    setHeld(vid, bytes) {
      run("UPDATE versions SET held = ? WHERE vid = ? AND clone IS NOT NULL", bytes, vid);
    },
    contentOf: (vid) =>
      all("SELECT hash FROM version_chunks WHERE vid = ? ORDER BY n", vid).map((row) =>
        text(row.hash),
      ),
    chunk(hash) {
      const row = get("SELECT enc, data FROM chunks WHERE hash = ?", hash);
      if (!row || !(row.data instanceof Uint8Array)) return null;
      const enc: EncodedChunk["enc"] = row.enc === "deflate-raw" ? "deflate-raw" : "raw";
      return { enc, data: row.data.slice().buffer };
    },
    storedBytes: () =>
      Number(
        get(
          `SELECT (SELECT COALESCE(SUM(bytes), 0) FROM chunks)
             + (SELECT COALESCE(SUM(held), 0) FROM versions) AS bytes`,
        )?.bytes,
      ),
    capRows: () =>
      all(
        `SELECT vid, record_id, ts, label, held, ${LIVE} AS live FROM versions
         WHERE owner IS NULL`,
      ).map((row) => ({
        vid: Number(row.vid),
        recordId: text(row.record_id),
        ts: Number(row.ts),
        label: textOrNull(row.label),
        held: Number(row.held ?? 0),
        live: row.live === 1,
      })),
    unnamedBytes: () =>
      Number(
        get(
          `SELECT (SELECT COALESCE(SUM(bytes), 0) FROM chunks WHERE hash NOT IN (
               SELECT part.hash FROM version_chunks part JOIN versions ON versions.vid = part.vid
               WHERE versions.label IS NOT NULL))
             + (SELECT COALESCE(SUM(held), 0) FROM versions WHERE label IS NULL) AS bytes`,
        )?.bytes,
      ),
    sizes() {
      const parts = new Map<number, ChunkRef[]>();
      for (const row of all(
        `SELECT part.vid, part.hash, chunks.bytes FROM version_chunks part
         JOIN chunks ON chunks.hash = part.hash`,
      )) {
        const vid = Number(row.vid);
        const list = parts.get(vid) ?? [];
        list.push({ hash: text(row.hash), bytes: Number(row.bytes) });
        parts.set(vid, list);
      }
      return all("SELECT vid, record_id, label, clone, held FROM versions WHERE owner IS NULL").map(
        (row) => ({
          recordId: text(row.record_id),
          named: row.label !== null,
          parts: parts.get(Number(row.vid)) ?? clonePart(row),
        }),
      );
    },
    filesWithHistory: () =>
      all(
        `SELECT record_id AS id FROM versions
         UNION SELECT id FROM files WHERE let_go IS NOT NULL`,
      ).map((row) => text(row.id)),
    firstTold(id) {
      if (!get("SELECT 1 AS there FROM files WHERE id = ? AND told IS NULL", id)) return false;
      run("UPDATE files SET told = 1 WHERE id = ?", id);
      return true;
    },
    forgetLetGo(id) {
      run("UPDATE files SET let_go = NULL WHERE id = ?", id);
    },
    letGo(vid, now) {
      run(
        "UPDATE files SET let_go = ? WHERE id = (SELECT record_id FROM versions WHERE vid = ?)",
        now,
        vid,
      );
      return deleteVersion(vid);
    },
    note(name, on) {
      const was = noted(name);
      if (was !== on)
        run(on ? "INSERT INTO notes VALUES (?)" : "DELETE FROM notes WHERE name = ?", name);
      return was !== on;
    },
    noted,
    openSessions: () =>
      all("SELECT record_id, payload FROM sessions WHERE ended = 0").map(sessionOf),
    unfinished: () =>
      all("SELECT vid, owner FROM versions WHERE owner IS NOT NULL").map((row) => ({
        vid: Number(row.vid),
        owner: text(row.owner),
      })),
  };
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The store in the database at `path`, opened by its first operation. `clones`
 *  are those its versions name. */
export function createSqliteVersionStore(
  path: string,
  host: SqliteFileHost,
  clones?: Pick<RealFileClones, "remove">,
): RealFileVersionStore {
  const owner = createSqliteOwner(path, host);
  let database: SqliteDatabase | null = null;
  let tail: Promise<unknown> = Promise.resolve();
  let disposed: Promise<void> | null = null;

  /** `attempt`, again while another program is in the way. */
  async function patiently<T>(attempt: () => T): Promise<T> {
    const until = performance.now() + BUSY_MS;
    for (let wait = 10; ; wait = Math.min(wait * 2, 250)) {
      try {
        return attempt();
      } catch (error) {
        if (!host.isBusy(error) || performance.now() > until) throw error;
      }
      await pause(wait);
    }
  }

  async function open(): Promise<SqliteDatabase> {
    if (database) return database;
    const opened = await patiently(() => host.open(path, { create: true, folder: "private" }));
    try {
      // This program does other work while it waits (`patiently`).
      opened.exec("PRAGMA busy_timeout=0");
      await patiently(() => {
        // (Before the first table, or it does nothing.)
        opened.exec("PRAGMA auto_vacuum=INCREMENTAL");
        opened.query("PRAGMA journal_mode=WAL").get();
        opened.exec("PRAGMA synchronous=NORMAL;PRAGMA secure_delete=ON;");
      });
      await patiently(() => {
        const version = () => Number(opened.query("PRAGMA user_version").get()?.user_version);
        if (version() === SCHEMA_VERSION) return;
        opened.exec("BEGIN IMMEDIATE");
        try {
          // (Another program may have been first.)
          const found = version();
          if (found > SCHEMA_VERSION)
            throw new Error(`${path} is from a later Yore (version ${String(found)})`);
          if (found === 1) opened.exec("ALTER TABLE files ADD COLUMN gone REAL");
          // (What was found to be gone before is found so again.)
          if (found === 1 || found === 2)
            opened.exec(
              "ALTER TABLE files ADD COLUMN gone_day INTEGER;UPDATE files SET gone = NULL;",
            );
          if (found >= 1 && found <= 3)
            opened.exec(
              `ALTER TABLE files ADD COLUMN told INTEGER;
               ALTER TABLE versions ADD COLUMN clone TEXT;
               ALTER TABLE versions ADD COLUMN held INTEGER;`,
            );
          opened.exec(`${SCHEMA}PRAGMA user_version=${String(SCHEMA_VERSION)};COMMIT;`);
        } catch (error) {
          opened.exec("ROLLBACK");
          throw error;
        }
      });
      owner.acquire();
    } catch (error) {
      opened.close();
      throw error;
    }
    database = opened;
    return opened;
  }

  /** Runs `work` on the database, after every earlier work. */
  function next<T>(work: (sql: SqliteDatabase) => Promise<T>): Promise<T> {
    if (disposed) return Promise.reject(new Error("The version store is closed"));
    const result = tail.then(async () => work(await open()));
    tail = result.catch(() => undefined);
    return result;
  }

  return {
    owner: owner.id,
    run: <T>(operation: (transaction: VersionTransaction) => Promise<T> | T): Promise<T> =>
      next(async (sql) => {
        await patiently(() => {
          sql.exec("BEGIN IMMEDIATE");
        });
        const gone: string[] = [];
        let answer: T;
        try {
          answer = await operation(transactionOf(sql, owner.id, (clone) => gone.push(clone)));
          sql.exec("COMMIT");
        } catch (error) {
          try {
            sql.exec("ROLLBACK");
          } catch {
            // SQLite rolled back already (a full disk).
          }
          throw error;
        }
        // (One that is left is found by the next look after all files.)
        for (const clone of gone)
          await clones?.remove(clone).catch((error: unknown) => {
            console.warn("[file-history]", clone, error);
          });
        return answer;
      }),
    // (A commit is on the disk by itself only under FULL, which each save
    // would wait for. One such commit takes all before it along.)
    sync: () =>
      next((sql) =>
        patiently(() => {
          sql.exec("PRAGMA synchronous=FULL");
          try {
            sql.exec("INSERT OR REPLACE INTO notes VALUES ('synced')");
          } finally {
            sql.exec("PRAGMA synchronous=NORMAL");
          }
        }),
      ),
    async giveBack() {
      const free = (sql: SqliteDatabase) =>
        Number(sql.query("PRAGMA freelist_count").get()?.freelist_count);
      for (let before = Infinity; ; ) {
        const left = await next((sql) =>
          patiently(() => {
            sql.exec(`PRAGMA incremental_vacuum(${String(GIVE_BACK_PAGES)})`);
            return free(sql);
          }),
        );
        // (Nothing more to give, or another program made as much again.)
        if (left === 0 || left >= before) break;
        before = left;
        await pause(0);
      }
      // The log still has the pages as they were. (While another program
      // reads them they stay, until one of its own next writes.)
      await next((sql) =>
        patiently(() => {
          sql.query("PRAGMA wal_checkpoint(TRUNCATE)").get();
        }),
      );
    },
    alive: (owners) => owner.alive(owners),
    dispose: () =>
      (disposed ??= (async () => {
        await tail;
        database?.close();
        database = null;
        await owner.dispose();
      })()),
  };
}
