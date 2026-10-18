# Compose a new native profile from browser transfers

`scripts/native/compose-profile-transfer.ts` joins the six browser transfer
sections into **a new profile directory**. It never edits an existing profile.
Each section is staged and read back by its own importer before a macOS
`renamex_np(RENAME_EXCL)` makes the finished directory visible at the chosen
path. If an import fails, only the private staging directory created for that
attempt is removed.

## Export from the browser

Stop writing to the browser profile while exporting. Run these from a
service-worker-controlled desktop, in a user gesture where the browser needs
a save picker:

| File | Browser function |
| --- | --- |
| Owner inventory | `saveBrowserProfileOwnerInventory()` in `scripts/profile/inspect-browser-profile.ts` |
| Browser folder-grant labels | `saveBrowserHostMountInventory()` in `scripts/profile/browser-host-mounts-transfer.ts` |
| Preferences and service rows | `downloadStorageSection()` in `scripts/profile/export-browser-storage.ts` |
| User files and history | `saveBrowserUserFsTransfer()` in `scripts/profile/export-browser-user-fs.ts` |
| Encrypted identity | `saveBrowserIdentityTransfer()` in `scripts/profile/export-browser-identity.ts` |
| Linux disk journals | `saveBrowserDiskJournalTransfer()` in `scripts/profile/export-browser-disk-journal.ts` |
| Local uploads | `saveBrowserLocalMediaTransfer()` in `scripts/profile/export-browser-local-media.ts` |
| NDK cache, including unpublished events | `saveBrowserNdkCacheTransfer()` in `scripts/profile/export-browser-ndk-cache.ts` |

The disk, local-media and NDK-cache exporters also produce valid empty sections when
their browser stores do not exist. Keep all files together. Create a JSON
manifest next to them, putting the owner inventory's JSON value under
`inventory`:

```json
{
  "schema": 1,
  "inventory": {
    "owners": [
      { "kind": "indexeddb", "name": "yore-identity", "state": "section-available" },
      { "kind": "indexeddb", "name": "yore-vfs", "state": "section-available" }
    ],
    "localSettingCount": 0,
    "uncovered": []
  },
  "hostMounts": { "schema": 1, "owner": "yore-host-mounts", "grants": [] },
  "storage": "yore-storage-section-v1.json",
  "userFs": "yore-user-fs.ndjson",
  "identity": "yore-identity-encrypted.json",
  "diskJournal": "yore-linux-disk.ndjson",
  "localMedia": "yore-local-media.ndjson",
  "ndkCache": "yore-ndk-cache.ndjson"
}
```

The names above are examples; use the actual saved filenames. Paths resolve
relative to the manifest. The identity export is encrypted. Its passphrase
must not be placed in the manifest, a command argument or an environment
variable. The identity exporter expects a confirmed passphrase from a secure
browser UI; do not type a literal passphrase into the developer console.

## Compose on the native host

On macOS, run the composer with a path that does **not** exist. It reads the
passphrase from stdin. For a Bash terminal, this keeps the passphrase out of
the command line and shell history:

```sh
bash -euo pipefail -c 'read -rsp "Transfer passphrase: " profile_pass; printf "\n"; printf %s "$profile_pass" | bun scripts/native/compose-profile-transfer.ts "$1" "$2"' -- /path/to/manifest.json /path/to/new-profile
```

The browser owner inventory is reclassified, not trusted at face value.
Unknown databases/caches stop composition. A `yore-host-mounts` database is
common even in a fresh profile: include the saved `hostMounts` JSON value so
the composer can confirm it contains no grants. If it lists saved folders,
composition stops and names the folders that need native reauthorization;
browser directory handles cannot be copied to the native host. The export
contains only labels, never handles or folder contents. The settings count
must still match. An audited local upload must have transferred bytes, any staged
Linux disk mode must appear in the owner inventory, and the NDK cache receipt's
presence must match the database owner. Every section receipt is
retained in the new profile alongside `profile-import-receipt.json`.

This command does not switch the desktop to the new profile. Launch with
`--profile /path/to/new-profile` only after reviewing the receipts and the
source-owner inventory. The source browser profile and transfer files are not
deleted.

With a locally built native Skia library, the composition test also boots a
desktop from its newly imported synthetic profile, captures a frame, disposes
the desktop, and reopens the imported identity:

```sh
YORE_SKIA_FFI_LIBRARY=/path/to/libyore-skia.dylib bun test scripts/native/compose-profile-transfer.test.ts
```

## Limits of this checkpoint

The eight browser exports are separate operations, not one atomic browser
snapshot. Keep programs idle during export; the compositor cannot prove that
the files came from the same instant or the same browser account. It refuses
unrecognized storage owners and nonempty folder grants because it cannot
silently drop them. Real-profile transfer, clean native launch, program-by-program
data acceptance, a native adapter for the staged NDK cache, upgrades and recovery still need evidence before #1264's
browser-data migration milestone can be called complete.
