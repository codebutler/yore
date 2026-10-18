# NDK cache in browser profile transfer

The browser's `yore-ndk-cache` database is a Dexie cache with nine stores. Some
rows can contain unpublished events or decrypted event content, so a native
profile transfer must preserve the entire database. Treat the export as private
data. The native desktop currently starts NDK without a cache adapter; the
staged SQLite file is **not yet used by NDK** and is not a completed profile
migration.

From a booted browser desktop, keep Nostr programs idle and call this from a
user gesture such as a console prompt:

```js
await (await import('/scripts/profile/export-browser-ndk-cache.ts')).saveBrowserNdkCacheTransfer()
```

The save picker opens before database rows are read. The exporter reads one
64-row page at a time, checks the nine-store schema, validates each key against
its row, and writes a line-oriented section with a final count and SHA-256
digest. It fails on an unrecognized or nonportable row rather than skipping it.
An absent database is represented explicitly as an empty section. Keep Nostr
programs idle because the pages are separate IndexedDB transactions.

Stage the saved file into a new private directory:

```sh
bun scripts/native/stage-ndk-cache-transfer.ts yore-ndk-cache.ndjson /path/to/new-ndk-stage
```

The importer verifies the complete section, inserts and reads back every row,
then writes `ndk-cache-import-receipt.json`. It refuses an existing destination
and removes its new directory on failure. `yore-ndk-cache.sqlite3` must be
composed with the other profile sections and connected to a native NDK cache
adapter before it can be activated. The profile owner inventory continues to
mark `yore-ndk-cache` as uncovered until that composition is implemented.
