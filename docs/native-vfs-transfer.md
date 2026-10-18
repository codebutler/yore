# Browser userFS transfer to a native staging root

This is the **user filesystem section** of #1264's profile migration. It carries
live inodes, parent/name links, file payloads, resource forks, append parts,
every retained version (with its original version ID), sessions, and version
state. It does not activate a profile or include preferences, identity, media
caches, host-directory grants, or engine disk journals.

## Export in the browser

Keep programs that write files closed during export. In a browser with the File
System Access save picker, invoke `saveBrowserUserFsTransfer()` from a user
click. The function lives in `scripts/profile/export-browser-user-fs.ts`; it
opens the picker before awaiting VFS work. The writer receives an NDJSON stream
and does not assemble the whole filesystem in a browser Blob. A browser without
a file-backed save picker refuses this path; it does not silently try an
unbounded in-memory download.

The export is **not encrypted** and contains personal files. Store and transfer
it accordingly. The section uses a versioned format, 256 KiB Blob chunks, and
a final SHA-256 hash chain. That catches accidental changes and truncation; it
is not a signature or proof of who created the file.

## Stage on native

```sh
bun scripts/native/stage-user-fs-transfer.ts /path/to/yore-user-fs.ndjson /path/to/new-staging-directory
```

The destination must not exist. The importer creates it with mode `0700`,
checks every line and Blob chunk, imports in parent-first order, preserves
version IDs, and re-exports the staged database to compare the final digest.
On failure it removes only the new staging directory. The source export and
any existing native profile remain intact. The receipt
`vfs-import-receipt.json` names the section, counts and digest; it is **not**
an activation marker.

Export can read one large file at a time without holding all files in memory.
The current native SQLite Blob codec still materializes each individual file
before its transaction, so a single extremely large file may exceed available
memory. A browser `File` object whose name or modification time is stored only
on the object is rejected until the native codec preserves that metadata.
Both failures are explicit; neither produces a successful receipt.

The staging workflow must join the other profile sections, validate their
references, and activate them atomically before this counts as a complete
browser-to-native migration.
