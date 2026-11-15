import type {
  SqliteFileHost,
  SqliteRow,
} from "../../../../../sdk/system/files/internal/backends/sqlite-host.ts";
import { createSqliteOwner } from "../../../../../sdk/system/files/internal/backends/sqlite-owner.ts";

function expect(condition: boolean, label: string): void {
  if (!condition) throw new Error(label);
}
function namedColumn(row: SqliteRow | null, name: string) {
  return row?.[name];
}
function expectRow(row: SqliteRow | null): void {
  if (!row) throw new Error("Missing SQLite row");
  expect(row.name === "雪\u0000🙂", "UTF-8/NUL text changed");
  expect(row.count === 42 && row.ratio === 1.25 && row.absent === null, "SQL scalar changed");
  const bytes = row.body;
  expect(bytes instanceof Uint8Array, "BLOB is not bytes");
  if (!(bytes instanceof Uint8Array)) throw new Error("Invalid BLOB");
  expect(
    bytes.length === 3 && bytes[0] === 4 && bytes[1] === 0 && bytes[2] === 255,
    "BLOB view changed",
  );
  const empty = row.empty;
  expect(empty instanceof Uint8Array && empty.length === 0, "Empty BLOB became NULL");
}
function rejects(operation: () => void, label: string): void {
  let rejected = false;
  try {
    operation();
  } catch {
    rejected = true;
  }
  expect(rejected, label);
}

/** Real SQLite connections on both hosts, including actual owner locks. */
export async function exerciseSqlite(
  host: SqliteFileHost,
  root: string,
  readOnly: boolean,
): Promise<void> {
  expect(await host.isDirectory(root), "Missing probe root directory");
  const path = `${root}/probe.sqlite3`;
  const db = host.open(path, { create: !readOnly });
  try {
    if (!readOnly) {
      db.exec(
        "CREATE TABLE content(id INTEGER PRIMARY KEY,name TEXT NOT NULL,count INTEGER NOT NULL,ratio REAL NOT NULL,absent TEXT,body BLOB NOT NULL,empty BLOB NOT NULL)",
      );
    }
    const lookup = db.query("SELECT name,count,ratio,absent,body,empty FROM content WHERE id=?");
    const names = db.query('SELECT ? AS "__proto__", ? AS "constructor"').get("plain", "column");
    expect(
      namedColumn(names, "__proto__") === "plain" && namedColumn(names, "constructor") === "column",
      "Column names became object behavior",
    );
    if (!readOnly) {
      const backing = new Uint8Array([99, 4, 0, 255, 99]);
      const inserted = db
        .query("INSERT INTO content VALUES(?,?,?,?,?,?,?)")
        .run(1, "雪\u0000🙂", 42, 1.25, null, backing.subarray(1, 4), new Uint8Array());
      expect(inserted.changes === 1 && inserted.lastInsertRowid === 1, "Insert result changed");
      backing.fill(8);
      expectRow(lookup.get(1));
      db.exec("BEGIN IMMEDIATE");
      db.query("UPDATE content SET name=? WHERE id=?").run("rolled back", 1);
      db.exec("ROLLBACK");
      rejects(() => db.query("INSERT INTO content(id) VALUES(?)").run(2), "Constraint was ignored");
      expect(lookup.get(99) === null, "Missing row is not null");
      expect(db.query("SELECT id FROM content").all().length === 1, "Failed write leaked");
      expectRow(lookup.get(1));
    } else expectRow(lookup.get(1));
    db.close();
    rejects(() => lookup.get(1), "Retired query accessed a closed database");
  } finally {
    db.close();
  }
  if (readOnly) {
    console.log("SQLite reopen: UTF-8/NUL, offset BLOB, empty BLOB and scalars preserved");
    return;
  }
  const owner = createSqliteOwner(path, host);
  const other = createSqliteOwner(path, host);
  try {
    owner.acquire();
    other.acquire();
    const live = await owner.alive([other.id, "invalid-owner"]);
    expect(
      live.has(owner.id) && live.has(other.id) && live.size === 2,
      "Live owner lock was missed",
    );
    await other.dispose();
    expect(!(await owner.alive([other.id])).has(other.id), "Retired owner remained live");
  } finally {
    await other.dispose();
    await owner.dispose();
  }
  expect(!(await host.exists(`${path}.owner-${owner.id}`)), "Owner sidecar leaked");
  console.log("SQLite write: binding, rollback, constraint, close and owner-lock checks passed");
}
