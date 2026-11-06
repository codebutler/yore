# SQLite record store

This probe runs the shared record-store policy with Bun SQLite and the scriptc SQLite host. It writes real TEXT and BLOB records, checks namespace isolation, rolls back a failed asynchronous transaction, runs the next queued transaction, and preserves offset byte views after the source changes. Both hosts reopen their own databases and read the other host's databases.

From the repository root, use an existing compiler and static SQLite archive:

```sh
SCRIPTC=/path/to/scriptc SQLITE_ARCHIVE=/path/to/libsqlite3.a \
  bun scripts/native/scriptc/probes/sqlite-filesystem/build.mjs \
  /path/to/external/scratch --records --run
```

The runner records source and archive hashes, build logs, executable dependencies, and each validation run in the scratch directory. Set `SQLITE_INCLUDE_DIR` if the headers are not adjacent to the archive's library directory.

This probe uses explicit text and byte codecs. It does not implement a portable identity codec or migrate existing Bun V8 records. The production Bun wrapper retains its existing codecs and database format.
