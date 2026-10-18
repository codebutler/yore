# Native external file transfer (#1394)

This is a bounded follow-up to the shared native desktop epic #1264. It adds
regular-file and virtual-file ingress through a private AppKit destination,
and egress through AppKit file promises. Physical Finder transfers and a
signed, sandboxed receiver have been exercised; the remaining limits below
must stay visible.

## Operation

From the checkout containing this change, install dependencies with
`bun install --frozen-lockfile`, then run:

```sh
bun run native:desktop --profile "$HOME/Library/Application Support/Yore Native Test/file-drag-trial"
```

The launcher verifies and rebuilds its FFI library when native inputs change.
Skia and SDL remain in the external caches described in
[native-desktop-manual.md](native-desktop-manual.md). There are no vendor changes,
runtime downloads, or separate native application implementations.

Drop regular files onto the Desktop or a writable Filer folder body. Files that
do not exist yet — a Mail attachment, a Photos picture, an image from a
browser — arrive as file promises and are imported the same way once the
source app has written them. The shared
importer classifies the copied bytes and creates the same records as the browser:
text for Text, raster images for Brush, and appropriate media/file records.
Imported names follow the existing policy: remove the last extension from the
VFS display name, preserve `origName`, and allocate a unique destination name.

For export, drag a file, folder or selection out through the native desktop's
outer window and onto an external file destination. The native peer publishes
one immutable file promise per top-level entry, including full folder trees.
This is a **copy**, never a move or deletion of the VFS source. The browser
offers a portable ZIP for folders or multi-selection. Zero-byte files are valid
exports on both hosts. The existing common MIME/name policy determines file
names; a binary record with no recognized MIME extension can export its
extensionless VFS name.

Close the outer native window to stop. Accepted reads/imports and a pending OS
file promise are awaited before storage and native resources are released.
Enable `YORE_NATIVE_FILE_DRAG_TRACE=1` for private AppKit handoff/write diagnostics.
Read and write errors remain errors and are logged; no placeholder file is
substituted for failed content.

## Inbound file URLs and promises

SDL's Cocoa window accepts existing paths, but a path string loses the
security-scoped grant carried by a Finder file URL. SDL also cannot receive
file promises. `file-receive.mm` places one transparent view above SDL's content
view. It is never a click, cursor or accessibility target, and it registers for
both file URLs and `NSFilePromiseReceiver.readableDraggedTypes`.

- Every drag is handled whole: each pasteboard item uses its promise when it
  has one, otherwise its existing file URL. AppKit chooses the first readable
  class requested; preferring the promise keeps its higher-quality contents.
  A mixed drag never loses its promised items.
- Hover uses the SDL drop kinds (13 begin, 14 over, 16 leave) in the same
  top-left window points. A drop emits **26** at once: the toolkit target is
  captured then, as a one-shot receipt, and stays highlighted while the source
  writes. Each promise is received into its own numbered directory of a fresh
  `mkdtemp` root (mode 0700) on one serial queue. Each file URL is copied into
  its numbered directory while its security-scoped resource is open; an alias
  is resolved to its target URL before copying, with both acquired scopes
  released afterwards. When every item has reported, **27** carries
  `{root, paths}` or `{root, error}`.
- The shared reader (`external-file-drop.ts`) reads those paths exactly as it
  reads an SDL batch, delivers them to the receipt, and removes the root
  afterwards — on success, failure, a refused target or retirement.
- Any reader error, a file that lands outside its own directory, or AppKit
  refusing the receive fails the **whole drop**: nothing is delivered and the
  failure is reported (`File transfer failed: …`). There is no partial batch.
- A later drag invalidates a receipt still waiting; its files are read by
  nobody and removed. Closing the desktop does not wait for another app to
  finish writing: the destination detaches, ignores late callbacks and
  deletes every root it made (the source sees a failed write).
- Dropped names are precomposed (NFC) by the shared reader. macOS file URLs
  return decomposed names, so before this an `é` dropped from Finder through
  SDL arrived as `e` plus a combining accent.

## Ownership and boundaries

- SDL drop begin/position/file/complete events remain in the host's owned
  event queue for other SDL sources. The AppKit destination emits the equivalent
  receipt events for file URLs and promises. Only the native host sees paths.
  File reads validate and read one
  descriptor, reject nonregular files, and await the whole batch on failure.
- Skia resolves the same topmost retained roots and toolkit targets used by
  internal dragging. An opaque window blocks targets below it. A captured target
  receipt is one-shot and invalidated by cancellation, a later drag, replacement,
  unmount, or shutdown. A toolkit target revision additionally rejects a callback
  replacement before its render patch flushes; the DOM adapter uses that guard too.
- Apps receive copied names/MIME/bytes, never AppKit objects or OS file grants.
  Shared Desktop/Filer policy owns classification, destination naming and writes.
  PNG encoding no longer requires browser `FileReader`; it preserves input bytes.
- Shared import tasks drain before their filesystem binding retires. The exact
  libmagic worker then terminates after its pending sniff requests. A subsequent
  desktop acquires a fresh generation; an old disposer cannot terminate it.
- Leaving the viewport hands each top-level file or folder snapshot to a
  private `NSFilePromiseProvider`. Each promise owns immutable bytes or a
  validated directory tree independently of the next drag, accepts one write,
  refuses overwriting an existing destination, and rejects late callbacks
  after retirement. The host waits for completion/cancellation. No event
  monitor or cleanup timer is global; a directory is built in a private sibling
  staging directory and published atomically.

## Explicit limits and remaining acceptance

- On an unlocked console, physical Finder drags imported a Unicode-named
  binary file and an empty text file into Desktop, then a binary file and a
  two-file batch into Filer. A physical Desktop-to-Finder drag exported the
  exact binary bytes. Pressing Escape while the Desktop showed its drop-target
  hover cue imported nothing. Each native session closed with zero tracked
  resources. OS-queued tests also pass independent AppKit promise import
  (files and folders) and export to an AppKit receiver.
- Native Filer now renders imported files in aligned List columns and switches
  through Icon and Column views in the SDL/Metal test. The test checks exact
  persisted names, types and bytes before inspecting the rendered rows.
- Inbound URLs and promises are tested two ways. `file-receive.test.ts` runs the
  production destination against a real file URL and stand-in receivers
  (owned URL copy, ordering, exact bytes, folders, failures, escaping names,
  mixed drags, detach during a write) and needs no console. It also asks AppKit's own drag hit test
  (the private `-[NSView _hitTest:dragTypes:]`, checked only where it exists)
  which view a drag reaches: the destination for both promise types and file
  URLs, even though its `hitTest:` is nil. The headless fixture cannot write a
  file URL to an AppKit pasteboard, so it calls the destination directly.
  `external-file-promise-gpu.test.ts` drags from
  an independent AppKit source app through the real drag server into Yore's
  Desktop (files, folder, failure, cancel); it needs an unlocked console and
  accessibility permission for the test driver. It passed on 2026-10-18.
- A promise whose source never answers keeps its target highlighted until the
  next drag or shutdown. There is no timeout.
- Directories are imported recursively; symbolic links are rejected. If any
  host read fails, none of that batch is delivered to the toolkit. Existing
  shared classification/write errors are reported by the shared importer.
- The Bun development host is not App Sandbox packaged. A signed, sandboxed
  AppKit fixture compiled with the production `file-receive.mm` destination
  received a physical Finder drop. Its source was unreadable before the drag;
  the destination copied all five expected bytes into its container. This
  tests the receiver's scoped copy, not a packaged Bun desktop. The source
  became readable after the drop, so the fixture does not prove immediate
  revocation when the scope closes. Unreadable files fail the whole batch.
- **Aliases are not exported** (decided for #1394). An alias has no portable
  payload: a Finder alias would point nowhere on the host, and a copy of its
  target is a different item. A selection holding an alias, or a folder that
  contains one, prepares a refusal instead of a snapshot (`FileDragRefusal`,
  `ALIAS_EXPORT_REFUSAL`). The drag still moves the items within Yore. On
  Skia, leaving the desktop reports "Couldn’t export selection: Aliases can’t
  be exported. Drag the original instead." once, through the source's own
  `onExportError`; nothing is reported on hover or for drags that stay
  inside. The DOM renderer refuses the same way but says nothing: a browser
  drag gives no reliable signal that the pointer left the page.
- Directory and multi-selection exports use the shared file-tree snapshot;
  names are validated, aliases are refused, and a failed directory write removes
  its private staging tree. Unsupported filenames are rejected.
- After handing an export to AppKit, moving it back into Yore cancels; it does not
  resume the retired internal gesture. Ordinary internal dragging remains shared.
- Retained tests cover logical coordinates at scales 1 and 2. The native receipt
  tests use the current display scale (2 in the physical run); live scale 1,
  multi-display transitions and other-app physical promise sources remain
  separately tracked.

## Reproducible checks

```sh
bun test sdk/platform/renderer/skia-file-drag.test.ts \
  sdk/gui/widget-kernel.test.ts scripts/native/external-file-drop.test.ts \
  sdk/system/files/internal/magic-session.test.ts

# Set this to a library built from this checkout by the documented native recipe.
export YORE_SKIA_FFI_LIBRARY="$HOME/Library/Caches/Yore Native/skia/ffi/libyore-skia.dylib"
YORE_SKIA_GPU_TESTS=1 bun test scripts/native/external-file-drop-gpu.test.ts
bun test scripts/native/file-promise.test.ts scripts/native/file-receive.test.ts

# Interactive macOS console + accessibility permission for the Bun test driver.
# This posts OS input; it is NOT physical HID evidence.
YORE_SKIA_GPU_TESTS=1 YORE_NATIVE_OS_DRAG_TESTS=1 \
  bun test scripts/native/external-file-export-gpu.test.ts
YORE_SKIA_GPU_TESTS=1 YORE_NATIVE_OS_DRAG_TESTS=1 \
  bun test scripts/native/external-file-promise-gpu.test.ts
YORE_SKIA_GPU_TESTS=1 YORE_NATIVE_OS_DRAG_TESTS=1 \
  bun test scripts/native/external-finder-drop-gpu.test.ts
# Run these separately: each drives the global pointer and Finder/AppKit windows.

# Optional physical App Sandbox check. Requires a local Apple Development
# signing identity and an unlocked console. The script prints unique paths.
YORE_FILE_GRANT_SIGNING_IDENTITY='Apple Development: Your Name (TEAMID)' \
  bash scripts/native/build-file-grant-sandbox.sh
# Run the printed .app/Contents/MacOS/YoreSandboxGrantProbe binary with the
# printed grant-é.bin path as its one argument. Drag that file from Finder
# into the visible probe window and inspect its stdout.

bun run lint
bun run format:check
bun run typecheck
bun run test
bun test scripts/renderer/ scripts/native/skia-dependencies.test.mjs \
  scripts/native/native-desktop-development.test.mjs \
  scripts/native/native-desktop-manual-launch.test.mjs
```

The SDL/Metal test imports binary, empty, Unicode, text and PNG fixtures into
Desktop and a Filer List-view folder, then starts a fresh process and checks every
record's name/type/bytes. Both children require natural exit and zero tracked
native resources. The AppKit promise controls run the actual private production
peer and cover snapshot ownership, empty files, duplicate/retired callbacks,
existing-file collisions and denied writes, without simulating OS acceptance.

Browser verification used repository-pinned `bunx agent-browser` against clean
reference `feda15b05` and this worktree. Synthetic `DataTransfer` events exercised
actual over/drop handlers on both revisions. All four record results matched;
inspected 1280×577 post-import screenshots were pixel-identical. Empty export
preparation now returns an actual zero-byte snapshot. This is browser handler and
rendering evidence, not a physical OS drag claim.

Verification checkpoint (2026-10-05): lint, formatting, configured typecheck,
inventory and the 16 browser-free Calculator scenarios pass. The standard suite
passes **6,490 tests with 30 optional skips**. An earlier contended aggregate had
three Wren timing failures; all three files passed in isolation (141 tests) and
the subsequent quiet aggregate passed without budget or CI-flag changes.
Renderer/build-recipe checks passed 39 tests; retained/host-read controls passed
42 tests. The broader native run passed 55 tests but the real Metal
`presentedAt > 0` check failed while the console was locked (GPU completion is
not physical presentation). That gate and the final OS-gesture cases remain
pending; neither is represented by the successful direct promise controls.

Verification checkpoint (2026-10-15): the SDL/Metal ingress test passes with
five imported files in Desktop and Filer and a fresh process verifying the same
records. The Filer List table's semantic grid, rows and headers have aligned
geometry; Icon and Column views switch and paint. The OS-queued export suite
passes all four cases (binary, empty, cancel and permission denial) with an
independent AppKit receiver, natural Yore shutdown and zero tracked native
resources. The test receiver exits on its terminal file-promise callback;
`NSApp stop:` there previously left its run loop parked after a successful
write. Physical Finder input and physical HID movement remain untested.
The final rebuilt-library import, AppKit promise, desktop and session subset
passes **15 tests / 93 assertions**, including fresh-process persistence and
natural shutdown. These checks do not replace the pending interactive gates.

Verification checkpoint (2026-10-17, inbound promises): the stand-in
destination fixture, the shared reader's promise protocol (11 tests), the
existing AppKit export controls, the SDL/Metal ingress test (with the new
destination installed above SDL's view) and the native build-recipe tests
pass against a library rebuilt from this checkout. The OS-queued promise
suite is written but skipped: the console was locked
(`console_available() == 0`), so no real drag server or NSFilePromiseReceiver
has been exercised yet. `filer-workflows-gpu.test.ts` fails the same way on
`origin/main` (`acceptExternalFileDrop` returns null at its chosen point); it
is not caused by this change.

Verification checkpoint (2026-10-18, unlocked console): the real drag server
and `NSFilePromiseReceiver` received an independent AppKit source's Unicode
binary file, zero-byte file and promised directory; the destination checked
exact bytes and names. Explicit source failure and cancellation left no
imported entries. The inbound OS-queued suite passed all four cases, as did
the outbound OS-queued suite (binary, empty, cancel and denied write). The
SDL/Metal Desktop and Filer import test also passed with fresh-process
persistence and natural shutdown. A Finder-origin test revealed and dragged a
Unicode-named binary file and an empty `.txt` through the real Finder window;
both arrived with their original names, MIME types and exact bytes. It uses
Finder Accessibility to locate the selected row or icon, then closes its
temporary Finder window. The independent promise source now stays
alive until the destination has consumed and removed its staging directory;
exiting as soon as its write callback returned caused an intermittent AppKit
read failure. The target is raised above unrelated windows before the drag,
and the test waits for the final record rather than counting the transient
`.import-*` staging record. The target includes captured child output in
failure reports. This is OS-queued evidence; the later physical checks below
are separate.

Verification checkpoint (2026-10-18, physical input and sandbox): Finder
imports to Desktop and Filer, a two-file Filer import, a Desktop-to-Finder
export, and an Escape-cancelled hover were driven by a person with a physical
mouse. Persisted names, MIME types and bytes matched their source fixtures.
A signed App Sandbox probe using the production AppKit receiver could not read
its Finder source before the drag (`SOURCE_READABLE_BEFORE 0`), received the
drop, and copied `00 01 ff 80 00` (`COPIED ... size=5 exact=1`) into its
container. The source read succeeded after the drag, so this only establishes
the receiver's authorized copy. The fixture build is reproducible with
`scripts/native/build-file-grant-sandbox.sh`. The full packaged Bun desktop,
physical other-app promises and live display-scale changes remain untested.
