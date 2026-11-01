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

Run native acceptance outside restrictive execution sandboxes: macOS PDFKit can
abort inside a worker when denied access to its system services. The tested
local bundle is ad-hoc signed, not Developer ID signed or notarized. Finder
launch, clean-machine acceptance and release signing remain release gates;
passing this smoke test does not establish support for every catalog app.

For lifetime diagnostics, launch with `YORE_NATIVE_LIFETIME_DEBUG=1`. The packaged
entrypoint records timer creation stacks and prints remaining referenced timers
after teardown (and again ten seconds later if the process is still running).
A “disposed” log line is not an exit check: an external smoke-test watchdog must
observe exit status 0. Do not use `process.exit()` to hide retained resources.
