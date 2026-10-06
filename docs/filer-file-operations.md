# Shared Filer file operations

Follow-up to native desktop epic #1264. Policy is in
`shell/file-manager/file-operations.ts`; desktop icons and all Filer modes use
`shell/file-manager/icon-menu.ts`. No separate native file-manager implementation.

## Behavior

- Interactive rename validates names and passes `overwrite: false`. Home's shared
  storage transaction rejects an occupied destination without deleting its inode
  or version history. Default low-level rename replacement semantics are unchanged.
- Rejected label commits notify the user and restore the old label, with lifetime
  and edit-generation checks. Menu actions observe asynchronous rejection.
- Duplicate copies regular file payloads/forks into a uniquely named sibling.
  Repeated Duplicate actions are serialized per selected filesystem. Folder
  duplication is disabled. This queue does not serialize independent external
  writers or other browser tabs.
- Empty Trash confirms the captured item count. Cancellation deletes nothing;
  confirmation resolves captured identities again, skips restored items, and
  leaves newly trashed entries alone. Deletion is sequential, so a failure may
  leave a partially emptied Trash; the error is reported, not hidden.
- Native Rename is disabled until the host advertises text input. Full filename
  editing, IME, sharing, recursive copying, directory transfers, virtual promises,
  and physical Finder/HID acceptance remain separate epic work.
- Mounted-host no-overwrite is a preflight check, not an atomic external-filesystem
  no-replace primitive. Home's transactional protection is stronger.

## Reproduce

```sh
bun test shell/file-manager/file-operations.test.ts \
  sdk/gui/internal/widgets/icon-grid-label.test.ts \
  sdk/system/files/internal/backends/host-fs.test.ts
YORE_SKIA_FFI_LIBRARY=/absolute/path/libyore-skia.dylib \
YORE_SKIA_GPU_TESTS=1 \
  bun test scripts/native/filer-workflows-gpu.test.ts
bun run lint
bun run format:check
bun run typecheck
bun run test
```

The focused storage test uses real SQLite, binary bytes and resource forks,
collision/history preservation, simultaneous Duplicate actions, trash/restore
with an occupied original name, and a fresh-process reopen. The Metal test uses
common desktop boot, retained pointer routing, external-drop value admission,
actual menu actions and confirmation buttons, export byte checks, and exact
resource cleanup. Without the environment flags, the Metal test skips.

Browser checks use the repository-pinned `bunx agent-browser`, production
`python3 dev-server.py`, disposable files, and `?user=FilerTest&saver=0&welcome=0`.
Reference revision: `ab100de87`. Check Rename onto an occupied name, both original
bodies and displayed labels, successful Rename, Duplicate body/identity, Empty
Trash cancellation and completed deletion. Compare the toolbar, sidebar, grid,
status bar, shell, and confirmation rendering. Screenshots belong in the PR;
this document does not depend on temporary local captures.
