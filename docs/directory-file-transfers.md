# Directory copies and multi-file transfers

Follow-up to [#1394](https://github.com/codebutler/pc/issues/1394), under
[the shared desktop epic](https://github.com/codebutler/pc/issues/1264).

## Shared policy

`VfsInstance.copy` recursively copies directories, preserves record payloads
(including resource forks), keeps aliases as aliases, and retains empty folders.
Every copied record gets its own identity. Copies into the source subtree and
existing directory destinations reject. On-demand file content is materialized
into the copy rather than retaining an external asset reference.

Directories are built in a temporary sibling and published through the existing
no-overwrite inode rename. Failed construction removes that owned sibling;
cleanup failures retain the original failure in an AggregateError. Filer's
Duplicate action uses no-overwrite publication for regular files too, protecting
against a destination created after name selection. Mounted backends need
no-overwrite directory rename for publication; browser host-directory Duplicate
stays disabled because that adapter does not implement directory rename.

The external drop contract contains either a file byte snapshot or a named tree
of children. Browser entry enumeration drains all `readEntries` batches. Native
SDL ingress recursively snapshots regular files and directories, rejecting
symbolic links and special files. Read failures reject the whole incoming
snapshot. This is not a new security-scoped host filesystem/grant boundary.

The importer captures the selected filesystem before asynchronous reads. It
classifies files with the existing shared classifier, preserves names inside
folders, and publishes each top-level item only after it is complete. Collisions
use unique names and no-overwrite rename. A later top-level failure reports the
failed item and already imported paths; this is explicit partial completion,
not an all-batch storage transaction. Desktop shutdown awaits acquired imports.

## Export

Filer's icon, list and column sources and desktop icons prepare the actual
selected paths. The toolkit invalidates stale preparations when the selection
changes. Files and directories become a copied, value-only tree. Empty directories are
explicit nodes; child names are literal (MIME extensions are only added to
standalone files). Duplicate export filenames
receive numbered suffixes. Single-file browser downloads retain their existing
name/MIME behavior; multiple selected entries use `Selected files.zip` because the
browser drag protocol has only one DownloadURL slot. ZIP construction runs in a
module worker, and shared runtime shutdown awaits outstanding preparations and
worker termination. A single selected folder downloads as `<folder>.zip`, with
its root and all descendants represented in the ZIP. This is a content export:
VFS record metadata, history and resource forks are not a portable backup format.
ZIP paths reject traversal, separators and duplicate names.

Native AppKit supplies one file/folder-promise provider per top-level entry,
retaining each independent snapshot through completion or cancellation. Folder
providers build an owned temporary sibling, then publish with `renamex_np`
`RENAME_EXCL`. Existing destinations are never overwritten; child-write failures
remove the staged tree and cleanup failures remain visible. Host filesystem
constraints (such as case-insensitive name collisions) fail the affected folder
instead of publishing a partial tree. Multiple top-level promises complete
independently, as in regular multi-file export. This does not add sandbox grants
or a filesystem defense against a malicious concurrent host process.

Aliases at any depth explicitly reject preparation of the whole selection.
Directories are supported; alias export remains unimplemented. Native inbound virtual promises,
security-scoped grants, and physical Finder/HID/scale acceptance remain in #1394.
The accepted test deferral has not been promoted to physical OS acceptance.
Filer icon multi-selection was exercised using its marquee; list/column views
have their existing modifier selection policy.

## Verification

- Real SQLite: nested copy/import, empty folders, Unicode and binary bytes,
  resource forks, aliases, independent identities, collision publication,
  exact filesystem capture during replacement, and awaited import disposal.
- DOM adapter: multiple directory enumeration batches and unreadable children.
- Shared retained drag: multi-file export, changed-selection late completion,
  existing occlusion, stale target, cancellation and disposal regressions.
- ZIP: independent Python zipfile decoding verifies both names and exact bytes.
- Browser (repository-pinned agent-browser): actual Duplicate menu activation,
  baseline/current menu screenshots, persisted bytes and empty folders;
  synthetic DOM directory drop into a real Filer folder; actual marquee
  selection followed by synthetic dragstart yielding both selected files in ZIP.
- Native Metal: actual shared Filer drop target receives a directory tree;
  retained input activates Duplicate; copied hierarchy/bytes verified; zero
  tracked native resources after awaited shutdown. AppKit protocol tests cover
  independent promises and batch completion. No physical Finder gesture claim.

Focused command:

```sh
bun test shell/file-manager/file-operations.test.ts \
  shell/file-manager/external-drop.test.ts \
  sdk/platform/renderer/dom/external-drop.test.ts \
  sdk/platform/renderer/skia-file-drag.test.ts sdk/gui/widget-kernel.test.ts \
  sdk/system/files/internal/transfer-zip.test.ts \
  sdk/system/files/internal/directory-export.test.ts scripts/native/external-file-drop.test.ts
```

Native command (use a freshly rebuilt binding, because the FFI adds a batch entry):

```sh
YORE_SKIA_FFI_LIBRARY=/absolute/path/libyore-skia.dylib YORE_SKIA_GPU_TESTS=1 \
  bun test scripts/native/filer-workflows-gpu.test.ts \
    scripts/native/file-promise.test.ts scripts/native/external-file-drop-gpu.test.ts
```

Local gate result (2026-10-06): lint, formatting, configured typecheck and the
architecture gates pass. Focused tests pass 150/150 (552 assertions); native
Metal/AppKit tests pass 3/3 (24 assertions). The configured aggregate reports
9,449 passed, 36 skipped and three timing failures: Wren prelude boot, Wren
import-every-module boot, and the shipped Help import scan. Isolated branch
controls pass 591/592; only import-every-module boot remains over its 100 ms
budget. The untouched `8e1e1dd26` reference reproduces all three timing failures
in its consecutive control run (589/592). These are local, load-sensitive
comparisons, not same-runner CI proof. No test budgets or CI flags changed.

### Folder-export follow-up

The shared snapshot/ZIP controls additionally cover nested empty directories,
literal descendant names, mixed file/folder selections, duplicate root names,
alias rejection, filesystem replacement, and awaited shutdown during a child
read. AppKit protocol controls cover immutable folder bytes, one-shot and
cancelled promises, existing-directory collisions and failed-child cleanup.

Browser verification compares the real Filer folder drag handler with the
predecessor: the old handler supplies no DownloadURL; the new handler supplies
`Project.zip`, independently decoded with `Project/`, `Project/empty/` and exact
`Project/notes` bytes. The selected folder, toolbar, sidebar, status and desktop
chrome retain their reference layout. The dragstart event is synthetic, not a
physical OS gesture. Native Metal verifies the shared snapshot and tree ABI
admission; AppKit writes are exercised directly through the actual provider
callback, not through Finder. The Filer test now asserts Rename against the
active text-input capability because native editing landed on main in parallel.

Follow-up validation: lint, formatting and configured typecheck pass; 155 focused
tests (583 assertions) and three native Metal/AppKit tests (28 assertions) pass.
The full configured run reports 9,747 passed, 46 skipped and one Wren timing
failure in each of two runs: import-every-module worker boot measured 127.6 ms
and 192.1 ms against its unchanged 100 ms limit. Isolated controls pass all 585
tests on both this branch (82.4 ms boot) and exact base `48a95dc8e` (85.9 ms).
No transfer assertion failed and no time budget was relaxed.

The exact unchanged `48a95dc8e` full-suite control reports 9,743 passed, 46
skipped and two Wren startup failures: prelude boot and import-every-module boot
(the latter 168.0 ms). These consecutive local runs support a preexisting timing
limitation; they are not same-runner CI evidence. Remote checks remain required.
