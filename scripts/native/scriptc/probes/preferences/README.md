# Native preferences through static SQLite

This probe uses the real portable native storage policy with a statically linked
SQLite adapter. It preserves `yore-preferences.sqlite3` and the existing
`preferences(key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(key))` schema,
including WAL mode. It does not bind the still-unimplemented desktop slice host.

The Bun desktop keeps its existing SQLite record adapter. Its storage policy now
lives in `sdk/platform/native/storage.ts`; `scripts/native/storage.ts` owns the
Bun construction and `scripts/native/scriptc/preferences.ts` owns the compiled
construction. Neither the scriptc adapter nor its policy imports Bun or V8.

The transaction boundary has a concrete callback result type. Returned storage
values stay in typed caller-owned variables instead of crossing an erased generic
return boundary, which pinned scriptc refuses for arrays. Transactions still
commit before local-change notifications and roll back failed callbacks.

## Run

Use an existing pinned compiler and SQLite archive; the runner downloads and
builds no dependencies. On macOS arm64, the installed Homebrew SQLite archive is
usable directly. Apple's SDK provides system SQLite dylib stubs, not a static
archive. Pass an explicit archive rather than silently falling back to a dylib.

```sh
SCRIPTC='/path/to/cached/scriptc-cli' \
SQLITE_ARCHIVE=/opt/homebrew/opt/sqlite/lib/libsqlite3.a \
PREFERENCES_BASELINE=/path/to/unchanged/pc/scripts/native/desktop.ts \
bun scripts/native/scriptc/probes/preferences/build.mjs /tmp/preferences-proof --run
```

The scratch directory receives the executable, FFI manifest, compile log, SQLite
archive SHA-256, dependency listing, fresh profiles and exact comparison result.
The runner requires SQLite symbols defined in the executable and rejects dynamic
dependencies outside `/usr/lib` and `/System/Library`. It currently uses macOS
inspection tools; this does not claim a verified Linux build.

The same scenario runs against the unchanged Bun implementation, extracted Bun
implementation and compiled native implementation. Each starts from an existing
database containing normal rows and a rejecting update trigger. Assertions cover:

- Existing rows, UTF-8 and embedded NUL in keys/values, empty values and ordered
  prefix enumeration.
- Actual-change notifications, no-op suppression, failed writes without a
  notification, and independent session values.
- Rollback of both updates and inserts, readonly and nested-transaction refusal,
  expired transaction handles, active-transaction disposal refusal and idempotent
  connection disposal.
- Reopening in a new process and cross-runtime reads of each implementation's
  database, with persistent values preserved and session storage empty.

The pinned `dbfc88bf8d66` compiler passed the differential proof on macOS arm64.
The inspected executable linked only `/usr/lib/libSystem.B.dylib`; SQLite was
static. The archive hash is recorded per run, not treated as a production vendor
pin. Packaging a pinned SQLite dependency and implementing identity/service codecs
and userFS ownership remain separate work.
