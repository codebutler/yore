# Browser profile transfer

The full browser-to-native profile transfer in #1264 is in progress. Its first
portable section covers local preferences and the six shared service databases
(Nostr, YoreWeb, Beacon, Chirp, Wire and chat history). It retains byte fields,
checks a SHA-256 digest for every row and the section manifest, and refuses an
existing native destination. The native command stages this section in a **new
directory**; it does not activate that directory as a desktop profile.

From an already booted browser desktop, run in the browser console:

```js
await (await import('/scripts/profile/export-browser-storage.ts')).downloadStorageSection()
```

This downloads `yore-storage-section-v1.json`. It contains personal data, so
keep it local. Export while programs are idle: the six separate IndexedDB
databases and preferences cannot yet be read as one point-in-time transaction.
The export refuses to proceed if an older program database's one-time copy
failed or skipped rows; those rows must be inspected before migration.
Stage it with:

```sh
bun scripts/native/stage-profile-storage.ts yore-storage-section-v1.json /path/to/new-staging-directory
```

The new output directory is private (`0700`). It includes two SQLite databases and `storage-import-receipt.json`
with the verified digest and row counts. The command validates the whole
section before creating the directory, reads the staged databases back, and
removes only its new directory if staging fails. It never changes an existing
profile or the browser export.

This section **does not** include the VFS files, histories, forks or append
parts; browser Cache Storage media; identity and host mount databases; or engine
journals. A complete profile bundle and atomic activation must cover those
owners and pass the comparisons in `docs/native-desktop-completion-plan.md`
before this staging output is used as a migrated desktop profile.
