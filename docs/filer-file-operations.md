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

## Recorded validation (PR #1453)

At implementation commit `ac0816f9b`, lint, format and configured typecheck pass.
Focused file/label/host tests: 19 passed. Opt-in Metal workflow: 1 passed with
14 assertions, including zero native resources after disposal. Browser checks
above passed; reference, changed layout, collision and both-host confirmation
screenshots are attached to PR #1453 through the GitHub CLI.

The configured aggregate gate is not green locally: the initial run reported
6,688 pass / 38 skip / 1 Wren diagnostics timing failure (124 ms against 120 ms).
The final run reported 6,687 pass / 38 skip / 2 different Wren timing failures:
semantic-token warm/cold comparison and all-module worker boot (126 ms against
100 ms). All three unchanged test files pass isolated on this branch and base
`ab100de87`; the latter two total 139 passing controls on each revision. No
budgets or CI flags were changed. See the PR for remote validation status.


Before merging, main advanced through Wrench #1384 (`ce730cbcb`). The integration
keeps its public promise-based `beginRename()` and Menu tree API. Shell-only
commit helpers are exported from `sdk/gui/desktop.ts`; they preserve pending
commit exclusion and rollback without adding a second public rename signature.
Menu rejection handling now lives in the Menu tree's click dispatcher.

Integrated validation: 30 focused tests pass; real Metal workflow passes all
14 assertions. Browser collision/rollback and Duplicate pass against current
main (`5a4b90c46`) with fresh screenshots. Lint, format and configured typecheck
pass. The expanded aggregate suite reports 9,433 pass / 36 skip / 8 timing or
timeout failures (Wrench completion, speech, generated-module import and boot,
desktop catalog, diagnostics, highlight and prelude boot). Limits remain intact;
remote CI must pass on the integrated head before merge.
