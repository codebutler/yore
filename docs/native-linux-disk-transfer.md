# Linux disk journals in native profile migration

Linux's compressed disk chunks live outside `yore-vfs`, in the browser
IndexedDB databases `yore-linux-disk-mmu` and `yore-linux-disk-nommu`. VFS
frame manifests refer to those chunks by path. A VFS-only export can carry
the manifest while losing the disk state it names.

The browser helper `saveBrowserDiskJournalTransfer()` in
`scripts/profile/export-browser-disk-journal.ts` is called from a user gesture
while Linux is stopped. It opens a file-backed save picker before reading
IndexedDB and streams one chunk at a time into a versioned NDJSON section. A
browser without database enumeration or a file-backed picker refuses; an
unknown disk mode, missing chunk or changed database also fails the export.
The file contains raw disk bytes and is **not encrypted**. Keep it private.

Each line records a mode, canonical frame/chunk path, size, bytes and SHA-256
digest. A final hash chain and count detect truncation, reordering and changed
bytes. They are integrity checks, not a signature. The format limits each
compressed chunk to 32 MiB and each line to 48 MiB; the total stream can be
larger than memory. The native importer checks paths and every digest before
accepting a record, writes one chunk at a time, and reads it back byte for
byte. It removes only a newly created staging root after any failure.

```sh
bun scripts/native/stage-disk-journal-transfer.ts /path/to/yore-linux-disk.ndjson /path/to/new-staging-directory
```

The `linux-disk-import-receipt.json` is a staging receipt, not an activation
marker. Before profile activation, the migration coordinator must check each
VFS frame manifest against the staged disk chunks and stage the remaining
profile owners. Tests use synthetic chunks only; no real browser disk is
exported by the agent.
