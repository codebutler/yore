# NDK cache in browser profile transfer

The browser's `yore-ndk-cache` database is a Dexie cache with nine stores. Some
rows can contain unpublished events or decrypted event content, so a native
profile transfer must preserve the entire database. Treat the export as private
data. The native desktop binds a SQLite adapter to this table when starting NDK
in that profile.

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
and removes its new directory on failure. The profile composer stages this
section and verifies that its presence matches the browser owner inventory.
When the composed profile starts natively, the SQLite adapter reads those rows
for cached queries, profiles, unpublished events and decrypted content; new
cache writes persist in the same table. A full browser-data migration still
requires acceptance against a real profile and the other section limits in
`docs/native-profile-composition.md`.
