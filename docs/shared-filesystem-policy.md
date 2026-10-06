# Shared filesystem and history policy

Tracked by [#1429](https://github.com/codebutler/pc/issues/1429), part of
[#1264](https://github.com/codebutler/pc/issues/1264).

## Boundary

Browser and Bun desktops run the same dispatcher (`createVfsInstance`), inode
engine (`createUserFs`), version ledger, and session/retention policy. Apps receive
`applicationVfs(instance)` on either host. The public Files service delegates to
the selected instance. File/session/value types do not import a browser adapter.

| Owner | Responsibility |
| --- | --- |
| `sdk/system/files/internal/vfs-instance.ts` | Mount routing, application volume, file operations, notifications, window-to-session attribution, public session handles, admitted-operation drain |
| `sdk/system/files/internal/user-fs-core.ts` | Stable inodes, paths, mutation semantics, checkpoints, labels, restore, session operations, recovery sequencing |
| `version-ledger.ts`, `versions-policy.ts` | Capture, bursts, session boundaries, attribution, retention, orphan decisions |
| `user-fs.ts` | IndexedDB requests/transactions, existing schema upgrades, packed payloads/chunks, browser owner-lock observation |
| `backends/native-sqlite-user-fs.ts` | Bun SQLite transactions/schema, existing record/Blob codec, history storage |
| `backends/sqlite-owner.ts` | Native owner liveness through OS-released SQLite locks; no session decisions |
| `browser-file-operations.ts`, `native-vfs.ts` | Host composition: persistence, catalog, participants, optional peers/quota/transport |

Browser boot initializes the same instance used by native boot. Dynamic host/disc
mounts reach that selected table, rather than a separate browser-global table.
Cross-tab messages enter the same notification policy without echoing. Merely
importing the browser composition does not acquire a channel.

The filesystem owns live session handles. Disposal closes admission, drains
accepted operations and already-ending sessions, closes writers, then retires
transport and storage. Session end is an idempotent, shared promise. Browser
storage shutdown waits for current packing, cancels its idle timer, terminates
its worker, closes IndexedDB, and releases its Web Lock.

## Existing data

IndexedDB stays at schema **5**. Its migrations, pending payloads, pack queue,
content-addressed chunks and chunk reference accounting remain in the adapter.
This is not an IndexedDB-to-SQLite migration.

SQLite upgrades **1 → 2** in a transaction. It adds `versions.history`, `sessions`
and `version_state`, without rewriting existing records, encoded snapshots or
Blob rows. The record/Blob codec remains **1**. Unknown schemas/codecs still fail
explicitly. Existing version IDs, file IDs, payload bytes and inode locations
survive; old versions have the shared `legacy` reason when listed.

Each SQLite connection owner holds an exclusive lock in a private
`yore-user-fs.sqlite3.owner-<uuid>` sidecar. Normal teardown deletes only its own
sidecar. Process death releases the OS lock; a later owner can distinguish an
abandoned explicit session from a concurrent live desktop. Crash sidecars may
remain as empty files; they contain no document data. Liveness observation is
not based on process IDs, which can be reused. Recovery snapshots candidates
before observing owners, so a newly admitted session cannot be mistaken for a
crash because its owner was absent from an earlier observation.

Both adapters use the same retention decisions. Their physical storage differs:
IndexedDB retains its packed chunk representation; SQLite retains its existing
Blob/snapshot codec. This change does not add SQLite chunk compression or migrate
other browser databases, preferences, identity data, emulator disks, or app-owned
storage.

## Shared GUI follow-through

Brush now passes `{window}` on saves, so both hosts attribute strokes to the
explicit document session instead of an implicit source session. The History
float uses `DesktopWindowSystem` for ownership, activation and close policy on
both hosts. No native History view or native document-session implementation was
added. Native text editing and its ongoing branch are separate.

## Verification

Automated checks:

```sh
bun run lint
bun run format:check
bun run typecheck
bun run test
bun test sdk/system/files/internal/shared-history.test.ts \
  sdk/system/files/internal/user-fs-core.test.ts \
  sdk/system/files/internal/backends/native-sqlite-user-fs.test.ts \
  sdk/system/files/internal/vfs-instance.test.ts
YORE_SKIA_FFI_LIBRARY=/absolute/path/libyore-skia.dylib \
YORE_SKIA_GPU_TESTS=1 bun test scripts/native/shared-filesystem-gpu.test.ts
```

The native GUI test runs the real shared desktop/Metal host with a disposable
profile: open Brush, route a stroke, save, checkpoint, close, reopen, show History,
raise the owner, hide/restore it, close and exit with zero tracked native Skia
resources. A fresh Bun process verifies identical persisted PNG bytes and closed
explicit sessions. This is retained-input evidence, not physical HID evidence.
`YORE_FILES_SCREENSHOT=/absolute/path.png` captures the complete History view.
The GPU check skips explicitly without the library and GUI-test opt-in.

The storage controls include the same 16-step history journey on real SQLite and
real browser IndexedDB, schema-1 migration, concurrent owners, actual SIGKILL
recovery, and late session admission during recovery. The browser-only fault
injection additionally verifies that `throw undefined` rolls back file, version
and session writes together, retaining the original rejection.

To run that browser check, start `python3 dev-server.py 8139` and use the pinned
`bunx agent-browser` with a worktree-specific session:

```sh
bunx agent-browser --session files-check open \
  'http://localhost:8139/?user=FilesTest&saver=0&welcome=0'
bunx agent-browser --session files-check eval \
  '(async()=>{await import("/shell/main.ts");return (await import("/scripts/renderer/check-browser-file-history.ts")).checkBrowserFileHistory();})()'
```

Browser reference: `0d114077a`. Before/after inspection covered Brush tools,
canvas/palette, saved drawing, title/status, History timeline/session rows,
checkpoint controls and the surrounding desktop. Actual browser pointer drawing,
close/reopen and explicit-session attribution passed. A fixture created and
packed by that reference revision was reopened by the new code on the **same
origin**: its ID, label, 65,536 data bytes, three resource-fork bytes, two chunks
and 576 stored chunk bytes survived unchanged. Terminal browser disposal released
the filesystem owner Web Lock and rejected further storage admission.
