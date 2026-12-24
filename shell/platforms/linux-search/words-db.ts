// The words of the user's files (SQLite's FTS5). Only which words are in which
// file is kept, not the text itself and not where in the file: the text is in
// the file, and a file that is found is read once more to show it.
import { mkdirSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
// @ts-expect-error -- bun:sqlite is provided only by the pinned native runtime.
import * as sqlite from "bun:sqlite";

interface Statement {
  all(...values: readonly (string | number)[]): unknown[];
  get(...values: readonly (string | number)[]): unknown;
  run(...values: readonly (string | number)[]): { lastInsertRowid: number | bigint };
}
interface Database {
  run(sql: string): void;
  query(sql: string): Statement;
  close(): void;
}
const { Database: Sqlite } = sqlite as unknown as {
  Database: new (path: string, options: { create: true }) => Database;
};

/** Another one begins anew. */
const VERSION = 4;
/** How long the words of what is gone may stay on the disk: to erase them the
 *  whole list is written once more. */
const ERASED_WITHIN_MS = 24 * 60 * 60 * 1000;
/** How much of it is written in one step, in SQLite's pages. */
const ERASED_AT_ONCE = 200;

export interface KeptFile {
  readonly id: number;
  readonly modified: number;
  readonly changed: number;
  readonly size: number;
}

export interface WordsDb {
  /** Every file it knows, by path; those without words, too. */
  files(): Map<string, KeptFile>;
  /** How many of them have words. */
  count(): number;
  bytes(): number;
  /** `words` null: there are none in it, so that it is not read again. */
  put(path: string, file: Omit<KeptFile, "id">, words: string | null): void;
  drop(path: string): void;
  /** The newest files under `folder` with all of `words`, each the beginning of
   *  one. */
  find(words: readonly string[], folder: string, most: number): string[];
  /** Whether it is time to erase what `drop` and `put` left. (The list has no
   *  file's text, so it cannot find a dropped file's words in itself: it only
   *  marks them as gone, until the parts of the list are written anew.) */
  hasToErase(): boolean;
  /** Erases some of it. False when all is. */
  erase(): boolean;
  /** Runs `work` as one change. */
  together(work: () => void): void;
  close(): void;
}

/** What was typed as the words that are looked for. */
export const wordsIn = (typed: string): string[] =>
  Array.from(typed.normalize("NFC").matchAll(/[\p{L}\p{N}\p{M}\p{Co}]+/gu), ([word]) => word).slice(
    0,
    16,
  );

export function deleteWords(path: string): void {
  for (const end of ["", "-wal", "-shm"]) rmSync(path + end, { force: true });
}

export function openWordsDb(path: string): WordsDb {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const open = (): Database => {
    const made = new Sqlite(path, { create: true });
    try {
      made.run("PRAGMA journal_mode = WAL");
      made.run("PRAGMA synchronous = NORMAL");
      // What is no longer used of the file is overwritten.
      made.run("PRAGMA secure_delete = ON");
      const { user_version: version } = made.query("PRAGMA user_version").get() as {
        user_version: number;
      };
      if (version === VERSION) return made;
      if (version !== 0) throw new Error("another version");
      made.run(
        "CREATE TABLE files (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, modified INTEGER NOT NULL, changed INTEGER NOT NULL, size INTEGER NOT NULL, has INTEGER NOT NULL) STRICT",
      );
      made.run(
        "CREATE VIRTUAL TABLE words USING fts5(text, content='', contentless_delete=1, detail=none, tokenize='unicode61 remove_diacritics 2')",
      );
      made.run(
        // (SQLite goes on with a merge that has begun, also after a new start. What
        // is dropped meanwhile it may have passed.)
        "CREATE TABLE erase (id INTEGER PRIMARY KEY CHECK (id = 1), since INTEGER NOT NULL, begun INTEGER NOT NULL DEFAULT 0, meanwhile INTEGER) STRICT",
      );
      made.run(`PRAGMA user_version = ${String(VERSION)}`);
      return made;
    } catch (error) {
      made.close();
      throw error;
    }
  };
  // One that is broken or of another version is made anew: the files are there.
  let db: Database;
  try {
    db = open();
  } catch {
    deleteWords(path);
    db = open();
  }
  const changes = () => (db.query("SELECT total_changes() AS n").get() as { n: number }).n;
  const drop = (each: string) => {
    const was = db.query("SELECT id FROM files WHERE path = ?").get(each) as { id: number } | null;
    if (!was) return;
    db.query("DELETE FROM words WHERE rowid = ?").run(was.id);
    db.query("DELETE FROM files WHERE id = ?").run(was.id);
    db.query("UPDATE erase SET meanwhile = ? WHERE begun = 1 AND meanwhile IS NULL").run(
      Date.now(),
    );
    db.query("INSERT OR IGNORE INTO erase (id, since) VALUES (1, ?)").run(Date.now());
  };
  const together = <T>(work: () => T): T => {
    db.run("BEGIN");
    try {
      const done = work();
      db.run("COMMIT");
      return done;
    } catch (error) {
      db.run("ROLLBACK");
      throw error;
    }
  };
  return {
    files: () =>
      new Map(
        (
          db.query("SELECT id, path, modified, changed, size FROM files").all() as (KeptFile & {
            path: string;
          })[]
        ).map((each) => [each.path, each]),
      ),
    count: () =>
      (db.query("SELECT count(*) AS n FROM files WHERE has = 1").get() as { n: number }).n,
    bytes: () =>
      ["", "-wal"].reduce(
        (sum, end) => sum + (statSync(path + end, { throwIfNoEntry: false })?.size ?? 0),
        0,
      ),
    put(each, { modified, changed, size }, words) {
      drop(each);
      const { lastInsertRowid: id } = db
        .query("INSERT INTO files (path, modified, changed, size, has) VALUES (?, ?, ?, ?, ?)")
        .run(each, modified, changed, size, words === null ? 0 : 1);
      if (words !== null)
        db.query("INSERT INTO words (rowid, text) VALUES (?, ?)").run(Number(id), words);
    },
    drop,
    find(words, folder, most) {
      if (!words.length) return [];
      const under = folder === "/" ? "/" : `${folder}/`;
      return (
        db
          .query(
            // (What begins with "a/" is what stands between "a/" and "a0".)
            "SELECT path FROM words JOIN files ON files.id = words.rowid WHERE words MATCH ? AND path >= ? AND path < ? ORDER BY modified DESC LIMIT ?",
          )
          .all(
            words.map((word) => `"${word}"*`).join(" "),
            under,
            `${under.slice(0, -1)}0`,
            most,
          ) as { path: string }[]
      ).map((each) => each.path);
    },
    hasToErase() {
      const left = db.query("SELECT since FROM erase").get() as { since: number } | null;
      // (Or the clock was put back.)
      return left !== null && Math.abs(Date.now() - left.since) >= ERASED_WITHIN_MS;
    },
    erase() {
      // The first makes one of all parts, the next ones go on with that; one that
      // changed next to nothing had nothing to do (SQLite's FTS5, "merge").
      // (One change: a merge that has begun and is not known to have is worse than none.)
      const isDone = together(() => {
        const isUnderWay = db.query("SELECT 1 FROM erase WHERE begun = 1").get() !== null;
        const before = changes();
        db.query("INSERT INTO words (words, rank) VALUES ('merge', ?)").run(
          isUnderWay ? ERASED_AT_ONCE : -ERASED_AT_ONCE,
        );
        if (changes() - before < 2) {
          db.query("DELETE FROM erase WHERE meanwhile IS NULL").run();
          db.query("UPDATE erase SET since = meanwhile, begun = 0, meanwhile = NULL").run();
          return true;
        }
        if (!isUnderWay) db.query("UPDATE erase SET begun = 1").run();
        return false;
      });
      if (!isDone) return true;
      // The journal has the old pages, too.
      db.query("PRAGMA wal_checkpoint(TRUNCATE)").get();
      return false;
    },
    together,
    close: () => {
      db.close();
    },
  };
}
