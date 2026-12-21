# Package the native desktop

`bun run native:package` builds a relocatable macOS arm64 `Yore.app`. Its
`Contents/MacOS/Yore` executable is produced by `Bun.build({ compile: ... })`
(the API equivalent of `bun build --compile`) and includes the Bun runtime and
main desktop module graph. Running it needs neither an installed Bun nor a
checkout or compiler.

The `.app` is the distribution unit. Native libraries, fonts, WAPs, WASM engines,
and worker source modules remain under `Contents/Resources`. This is not a lone
executable with every asset embedded. Workers and their dynamic imports retain
the original module layout so the bundled Bun runtime can load them. The browser
and development launchers keep their existing source-based workflow.

## Build

First build the dependencies described in [the native desktop manual](native-desktop-manual.md),
including WebRTC. Build a current FFI library, then package it:

```sh
bun scripts/native/build-skia-ffi.mjs \
  --cache "$HOME/Library/Caches/Yore Native/skia" \
  --sdl "$HOME/Library/Caches/Yore Native/sdl3-3.4.16/install" \
  --angle-cache "$HOME/Library/Caches/Yore Native/angle" \
  --output /tmp/yore-release-ffi

bun run native:package \
  --library /tmp/yore-release-ffi/libyore-skia.dylib \
  --output /tmp/Yore.app
```

Omit `--angle-cache` from the FFI build to package without WebGL. The packager
requires the verified WebRTC library at its documented default path; use
`--rtc /path/to/libyore-rtc.dylib` to select another build. It checks source
hashes and native provenance, copies non-system dynamic dependencies, rewrites
load paths, and ad-hoc signs and verifies the bundle. Xcode command-line tools
are required on the packaging machine only. Existing output paths are refused.

A single app's bundle (`scripts/native/scriptc/standalone/build-app.ts <app>
--bun --bundle <out>.app --library <libyore-skia.dylib>`) makes the same
source and provenance check before it compiles anything. A library built from
an earlier revision is refused, naming the native source that changed, instead
of failing at launch on a symbol it lacks (`ys_app_pending`, for one). Build a
current one with `build-skia-ffi.mjs` as above.

A `--bun` bundle also carries native Yoga (`libyore-yoga.dylib`), which
`build-app.ts` builds from the checkout by itself and caches under
`~/Library/Caches/Yore Native/yoga`: an executable compiled with `--aot`
interprets WebAssembly, so the wasm Yoga would cost it ~15 ms a relayout. The
first build on a machine needs Yoga's pinned source archive once
(`--yoga-source <archive>`; the error names where to get it). See
`scripts/native/scriptc/yoga/README.md`.

Resources come from an explicit set of tracked directories; local profiles,
credentials, node_modules, build caches and verification screenshots are not
included. Changes to tracked files are included, so commit the intended release
before producing a distributable build. The package record identifies the base
revision and Bun version; it is not a reproducible-build attestation.

## Run

Open `Yore.app` in Finder, or run its executable:

```sh
/tmp/Yore.app/Contents/MacOS/Yore
/tmp/Yore.app/Contents/MacOS/Yore --app calc
/tmp/Yore.app/Contents/MacOS/Yore --profile /tmp/yore-test-profile
```

The default profile is `~/Library/Application Support/Yore/desktop-profile`,
separate from development's `Yore Native Test` profiles. Log Off, Restart and
Factory Reset use the same supervised session lifecycle as development; each
session relaunches the packaged executable with an internal session argument.
Moving the app does not move or reset its profile.

## Verify

```sh
bun test scripts/native/compiled-resource-paths.test.mjs scripts/native/session-supervisor.test.ts
mv /tmp/Yore.app "/tmp/Yore Relocated.app"
cd /
env -i HOME="$HOME" PATH=/usr/bin:/bin \
  "/tmp/Yore Relocated.app/Contents/MacOS/Yore" \
  --smoke-test /tmp/yore-package-smoke
```

The smoke test uses a temporary profile, boots the real native renderer without
an OS window, waits for Calc's window, saves `desktop.png`, opens a bundled PDF
in a native worker, and awaits disposal. Inspect the screenshot: desktop icons,
taskbar, Calc's display and every keypad row should be present. The compilation
regression also removes its source tree, relocates through a Unicode/space path,
loads an asset and a worker, and checks the supervisor's IPC restart receipt
from the executable's child process.

Run native acceptance outside restrictive execution sandboxes: macOS system
frameworks (the print peer's PDFKit among them) can abort when denied access to
their system services. The tested
local bundle is ad-hoc signed, not Developer ID signed or notarized. Finder
launch, clean-machine acceptance and release signing remain release gates;
passing this smoke test does not establish support for every catalog app.

For lifetime diagnostics, launch with `YORE_NATIVE_LIFETIME_DEBUG=1`. The packaged
entrypoint records timer creation stacks and prints remaining referenced timers
after teardown (and again ten seconds later if the process is still running).
A “disposed” log line is not an exit check: an external smoke-test watchdog must
observe exit status 0. Do not use `process.exit()` to hide retained resources.

Resize diagnostics are enabled with `YORE_NATIVE_RESIZE_DEBUG=1`. They report
geometry revisions and failed acquisition/presentation receipts. A size change
while macOS animates a window discards that frame and retries after the desktop
receives the new geometry; unrelated rendering errors still terminate the session.

To exercise the compiled app with real AppKit animations and maximize/restore:

```sh
CARGO_TARGET_DIR=/tmp/yore-resize-smoke-target MACOSX_DEPLOYMENT_TARGET=14.0 \
  cargo rustc --release --locked \
  --manifest-path sdk/platform/native/yore-native/Cargo.toml \
  --no-default-features --features probes --lib --crate-type cdylib
YORE_NATIVE_RESIZE_DEBUG=1 /tmp/yore-release/Yore.app/Contents/MacOS/Yore --resize-smoke-test /tmp/yore-resize-smoke-target/release/libyore_native.dylib /tmp/yore-resize-smoke
```

This uses a temporary profile, verifies fresh frames after 20 animated resizes
and four maximize/restore transitions, saves a screenshot, and checks the PDF
worker before shutting down. The helper is test tooling, not a runtime dependency.

`YORE_NATIVE_LIFETIME_DEBUG=1` reports referenced timers after shutdown. The
transport releases relay clients and cached physical peers when the final room
closes, so successful disposal can also become a natural process exit.
