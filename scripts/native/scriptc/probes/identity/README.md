# Portable identity persistence

This probe runs the same identity owner over Bun SQLite and scriptc's static SQLite host. Both write and reopen their own databases and read the other host's records. It checks 32-byte subarray keys, nested byte views and `undefined`, Unicode/NUL text, independent reads, and neighbor settings. A separate legacy database must be refused while retaining its exact marker and bytes.

```sh
SCRIPTC=/path/to/scriptc SQLITE_ARCHIVE=/path/to/libsqlite3.a \
  bun scripts/native/scriptc/probes/sqlite-filesystem/build.mjs \
  /path/to/external/scratch --identity --run
```

The runner retains input hashes, native dependencies and every write/reopen/cross-read log. Native validation uses the development compiler's discarded generic-record-call support; the pinned toolchain does not yet include that fix.

`createScriptcIdentity(directory)` uses `yore-identity.sqlite3` in an explicit profile. Its `yore-native-value-v1` rows contain a versioned UTF-8 representation of data trees: strings, booleans, numbers (including nonfinite values and negative zero), `null`, `undefined`, Uint8Array bytes, dense arrays and plain records. It rejects functions, symbols, accessors, unsupported object prototypes, sparse arrays, additional array properties, non-enumerable record properties, and shared/cyclic object graphs before writing. It does not silently coerce unsupported preferences to JSON.

The existing Bun host continues to use `bun-v8-serialize-v1`. Opening the portable host checks every existing row before admitting writes and refuses an incompatible encoding or malformed known identity record. There is no automatic migration. Secret-key validation and generation remain owned by the shared identity system.

This is a persistence proof. It does not boot the desktop or produce a desktop screenshot.
