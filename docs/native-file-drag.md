# Native external file transfer (#1394)

This is a bounded follow-up to the shared native desktop epic #1264. It adds
regular-file ingress through SDL and single-file egress through AppKit file
promises. It does **not** establish complete Filer GUI or physical Finder/HID
acceptance. The remaining gates below must stay visible.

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

Drop regular files onto the Desktop or a writable Filer folder body. The shared
importer classifies the copied bytes and creates the same records as the browser:
text for Text, raster images for Brush, and appropriate media/file records.
Imported names follow the existing policy: remove the last extension from the
VFS display name, preserve `origName`, and allocate a unique destination name.

For export, drag a file icon out through the native desktop's outer window and
onto an external file destination. The native peer publishes the toolkit's
prepared filename and immutable byte snapshot. This is a **copy**, never a move
or deletion of the VFS source. Zero-byte files are valid exports on both hosts.
The existing common MIME/name policy determines the exported name; a binary
record with no recognized MIME extension can export its extensionless VFS name.

Close the outer native window to stop. Accepted reads/imports and a pending OS
file promise are awaited before storage and native resources are released.
Enable `YORE_NATIVE_FILE_DRAG_TRACE=1` for private AppKit handoff/write diagnostics.
Read and write errors remain errors and are logged; no placeholder file is
substituted for failed content.

## Ownership and boundaries

- SDL drop begin/position/file/complete events are copied into the host's owned
  event queue. Only the native host sees paths. File reads validate and read one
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
- Leaving the viewport hands the prepared single-file snapshot to a private
  `NSFilePromiseProvider`. Each promise owns immutable bytes independently of the
  next drag, accepts one write, refuses overwriting an existing file, and rejects
  late callbacks after retirement. The host waits for completion/cancellation.
  No event monitor, temp export directory, or cleanup timer is global.

## Explicit limits and remaining acceptance

- **Physical Finder/HID acceptance remains pending.** The unlocked-console,
  OS-queued test now passes binary, empty, cancellation and denied-write cases
  through an independent AppKit receiver; it is not physical HID evidence.
- Native Filer now renders imported files in aligned List columns and switches
  through Icon and Column views in the SDL/Metal test. The test checks exact
  persisted names, types and bytes before inspecting the rendered rows.
- Inbound promised/virtual files are not implemented. The pinned SDL Cocoa backend
  accepts existing file paths, not `NSFilePromiseReceiver` materialization.
- Directories are rejected explicitly. There is no recursive import. If any host
  read fails, none of that batch is delivered to the toolkit. Existing shared
  classification/write errors are reported by the shared importer.
- This development host is not App Sandbox packaged. A path does not claim a
  security-scoped grant; unreadable files fail. Security-scoped bookmark/grant
  acquisition belongs with a deliberately sandboxed native host.
- Export uses the existing **single-file** toolkit contract. Directory and
  multi-selection exports are not implied. Unsupported filenames are rejected.
- After handing an export to AppKit, moving it back into Yore cancels; it does not
  resume the retired internal gesture. Ordinary internal dragging remains shared.
- Retained tests cover logical coordinates at scales 1 and 2. The native receipt
  tests use the current display scale; live multi-display/scale transitions and
  real outside-window HID capture remain separately tracked.

## Reproducible checks

```sh
bun test sdk/platform/renderer/skia-file-drag.test.ts \
  sdk/gui/widget-kernel.test.ts scripts/native/external-file-drop.test.ts \
  sdk/system/files/internal/magic-session.test.ts

# Set this to a library built from this checkout by the documented native recipe.
export YORE_SKIA_FFI_LIBRARY="$HOME/Library/Caches/Yore Native/skia/ffi/libyore-skia.dylib"
YORE_SKIA_GPU_TESTS=1 bun test scripts/native/external-file-drop-gpu.test.ts
bun test scripts/native/file-promise.test.ts

# Interactive macOS console + accessibility permission for the Bun test driver.
# This posts OS input; it is NOT physical HID evidence.
YORE_SKIA_GPU_TESTS=1 YORE_NATIVE_OS_DRAG_TESTS=1 \
  YORE_NATIVE_FILE_DRAG_TRACE=1 bun test scripts/native/external-file-export-gpu.test.ts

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
