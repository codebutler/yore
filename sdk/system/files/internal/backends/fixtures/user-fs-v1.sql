-- Original schema 1, before shared session/history support.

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

