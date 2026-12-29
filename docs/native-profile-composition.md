# Compose a new native profile from browser transfers

**Issue:** #2706 (related: #2558)

`scripts/native/compose-profile-transfer.ts` builds **a new native profile
directory** from a browser profile transfer archive (or legacy six-section
manifest). It never edits an existing profile. Each section is staged and read
back by its own importer before a macOS `renamex_np(RENAME_EXCL)` makes the
finished directory visible at the chosen path. If an import fails, only the
private staging directory created for that attempt is removed.

## Export from the browser (unified atomic archive)

Open **Settings ▸ Security ▸ Profile Transfer** in the browser desktop (or call
`saveBrowserProfileBundle(passphrase)` from
`scripts/profile/export-browser-profile.ts`).

1. Stop writing to the browser profile (close active editors/emulators).
2. Confirm the **Profile Storage** summary: it automatically detects whether
   `/Home` runs on **OPFS (`yorefs/` + `yore-files`)** or the **IndexedDB
   (`yore-vfs`)** fallback, lists any saved browser folder grants
   (`yore-host-mounts`) that will need native reauthorization, and notes any
   re-downloadable caches (`webllm/*`, `linux-debian-*`).
3. Enter and confirm a unique 16–1024 character transfer passphrase (used to
   AES-256-GCM encrypt your identity keys inside the archive; never logged or
   written to preferences or receipts).
4. Click **Export Profile Archive…** to stream one authenticated
   `yore-profile-YYYY-MM-DD.yoreprofile` file directly to disk.

Before writing the archive's closing hash footer, the exporter re-checks every
storage owner, local settings count, preferences/service-database digest,
identity lifetime revision, Home VFS inventory, and host-mount grant list. If
anything changed during export, the stream aborts without finalizing a partial
archive.

## Compose on the native host

On macOS, pass the `.yoreprofile` archive (or a legacy `manifest.json`) and a
destination path that does **not** exist. Pipe the transfer passphrase on stdin
so it never enters argv, shell history, or environment variables:

```sh
bash -euo pipefail -c 'read -rsp "Transfer passphrase: " profile_pass; printf "\n"; printf %s "$profile_pass" | bun scripts/native/compose-profile-transfer.ts "$1" "$2"' -- /path/to/yore-profile-YYYY-MM-DD.yoreprofile /path/to/new-profile
```

### Reauthorizing browser folder grants (`yore-host-mounts`)

Browser `FileSystemDirectoryHandle` grants cannot be copied into a native
profile. The archive carries only their labels and keys. If the browser profile
had mounted host folders, `compose-profile-transfer.ts` refuses to silently
drop them and names every unresolved folder. Choose one of three explicit paths:

- **Reauthorize at import time:** pass `--reauthorize-mount <key>=<directory>`
  (repeatable) and/or `--dismiss-mount <key>`. Each path is verified as an
  existing host directory and saved to `yore-host-mounts.json` so it remounts
  automatically on boot.
- **Defer to the native desktop UI:** pass `--defer-host-mounts`. Each browser
  folder label is staged as `pending-reauthorization` with no host path. On
  boot, the native desktop notifies you and lists the pending folders in
  **Settings ▸ Security ▸ Profile Transfer**, where **Choose Folder…** opens
  macOS's folder picker and mounts the authorized folder immediately (or
  **Dismiss** declines it).

### Verification and receipts

The archive's last line is `["bundle-end", id, summary, sha256, { pubkey, sig }]`.
`sha256` is a chained hash over every line before it, so over every file,
setting and row; `sig` is the profile's own identity signing the id and that
hash (`sdk/system/profile-migration/internal/bundle-signature.ts`). The encrypted
keys show only whose keys they are; the signature shows that the rest was not
swapped. An archive whose signature is wrong, or by another identity than the
one in it, is refused. An archive of an older Yore has none (four parts in its
last line): the command warns, takes it, and writes `signedBy: null` in the
receipt. It sets nothing in such an archive aside, so use it only with one you
kept yourself.

The browser owner inventory is reclassified, not trusted at face value.
Unknown databases or caches stop composition. Re-downloadable caches
(`webllm/model`, `webllm/wasm`, `webllm/config`, `linux-debian-*`) are recorded
in `profile-import-receipt.json` under `skippedRedownloadableCaches`. Every
section receipt is retained in the new profile alongside
`profile-import-receipt.json` and `host-mounts-import-receipt.json`.

This command does not switch the desktop to the new profile. Launch with
`--profile /path/to/new-profile` only after reviewing the receipts. The source
browser profile and transfer archive are never deleted.

With a locally built native Skia library, the acceptance tests also boot a
desktop from the newly imported profile, capture a frame, dispose the desktop,
and reopen the imported identity:

```sh
YORE_SKIA_FFI_LIBRARY=/path/to/libyore-skia.dylib bun test scripts/native/compose-profile-transfer.test.ts scripts/native/m4-profile-migration-acceptance.test.ts
```

## Legacy separate-section exports

The original per-section helpers under `scripts/profile/` remain supported for
diagnostics and backwards compatibility, and `compose-profile-transfer.ts`
still accepts a legacy `manifest.json` referencing separate section files:

| File | Browser function |
| --- | --- |
| Unified archive (recommended) | `saveBrowserProfileBundle()` in `scripts/profile/export-browser-profile.ts` |
| Owner inventory | `saveBrowserProfileOwnerInventory()` in `scripts/profile/inspect-browser-profile.ts` |
| Browser folder-grant labels | `saveBrowserHostMountInventory()` in `scripts/profile/browser-host-mounts-transfer.ts` |
| Preferences and service rows | `downloadStorageSection()` in `scripts/profile/export-browser-storage.ts` |
| User files and history (OPFS or IDB) | `saveBrowserUserFsTransfer()` in `scripts/profile/export-browser-user-fs.ts` |
| Encrypted identity | `saveBrowserIdentityTransfer()` in `scripts/profile/export-browser-identity.ts` |
| Linux disk journals | `saveBrowserDiskJournalTransfer()` in `scripts/profile/export-browser-disk-journal.ts` |
| Local uploads | `saveBrowserLocalMediaTransfer()` in `scripts/profile/export-browser-local-media.ts` |
| NDK cache, including unpublished events | `saveBrowserNdkCacheTransfer()` in `scripts/profile/export-browser-ndk-cache.ts` |
