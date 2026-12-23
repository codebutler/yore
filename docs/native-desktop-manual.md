# Try the native desktop on macOS

The native development launcher uses Bun FFI, compiled Skia Ganesh Metal and an
SDL3 window in each supervised desktop process. Browser and native use the same desktop startup,
shell, apps and drawing calls. Native frames stay on the GPU through presentation;
CPU readback occurs only for an explicitly requested screenshot/export.

## First setup

macOS arm64, Xcode command-line tools, CMake, Ninja, Python 3 and Bun are required.
Build the pinned native dependencies into an external cache:

```sh
bun scripts/native/build-skia-dependencies.mjs \
  --cache "$HOME/Library/Caches/Yore Native/skia" --fetch --build
curl -fL https://github.com/libsdl-org/SDL/releases/download/release-3.4.16/SDL3-3.4.16.tar.gz \
  -o /private/tmp/SDL3-3.4.16.tar.gz
bun scripts/native/build-macos-sdl3.mjs \
  --source-tar /private/tmp/SDL3-3.4.16.tar.gz \
  --output "$HOME/Library/Caches/Yore Native/sdl3-3.4.16"
```

The Skia recipe verifies the exact source commit, CSS line-height patch, build
flags and resulting archives. It builds native Skia for the Bun FFI host.
Fetching is explicit and build-time only. Runtime requires no
network downloads. See [native source provenance](../vendor/skia/SOURCE.md).

For YoreNet (collaboration, chat, everything peer-to-peer), also build the
native WebRTC library ([provenance](../vendor/libdatachannel/SOURCE.md));
without it the desktop runs and YoreNet says it is unavailable:

```sh
bun scripts/native/build-rtc.mjs --cache "$HOME/Library/Caches/Yore Native/rtc" --fetch
```

The SDL recipe verifies its pinned tarball hash and requires a new output
directory. With that installation available:

```sh
bun run native:desktop
```

Use `--skia-cache /absolute/path/to/cache` for a different verified Skia cache.
An explicit `--sdl /absolute/path/to/install` takes precedence. Otherwise the
launcher uses the SDL location recorded by its previous native build, or checks
the documented default installation on first use. Default discovery verifies
installed headers, the pinned version, and library bytes against the completed
SDL build record. It never selects a partial source/build tree.

Both dependency recipes must finish before launch. If setup was interrupted, the
launcher identifies missing Skia and SDL artifacts separately without changing
the cache or starting another build. An active build should be allowed to finish.
A stopped Skia build can be resumed with the same `--cache ... --build` command.
The SDL recipe requires a new output directory; preserve an incomplete directory
when diagnosing it, and choose another output directory for a deliberate retry.
Pass that retry's completed `install` directory with `--sdl`.

Native WebGL (Teapot) additionally needs the pinned ANGLE build. It is optional;
without it the desktop starts and says so, and worker WebGL canvases fail
visibly:

```sh
bun scripts/native/build-angle-dependencies.mjs \
  --cache "$HOME/Library/Caches/Yore Native/angle" --fetch --build
```

The launcher uses that default cache when it verifies; `--angle-cache <dir>`
selects another (which must verify) and `--no-angle` skips it. See
[native WebGL](native-webgl.md).
The launcher verifies cached outputs and recompiles the FFI library when native
source, headers, dependencies or toolchain change. It never bundles/copies app
TypeScript or assets. Checkout edits take effect on the next launch; development
is restart-based. The earlier CPU helper/package probes are not the launcher.

## Packaging

To produce a self-contained `Yore.app` with a compiled Bun executable, see
[native desktop packaging](native-desktop-packaging.md). Development launch
continues to load source and assets directly from the checkout.

## Standalone Mac apps

`scripts/native/scriptc/standalone/build-app.ts` packages one app as its own
`.app`, with no Yore desktop around it. Native TypeScript apps (Glyphs) and
the shipped Wrench apps (Calc, Clock, Tasks) both build. `build-app.ts --help` prints the flags.

You need the Skia and SDL caches from [First setup](#first-setup), and a Skia
FFI library built from the same checkout. A library from an earlier revision
is refused before anything compiles, with the native source that changed:

```sh
bun scripts/native/build-skia-ffi.mjs \
  --cache "$HOME/Library/Caches/Yore Native/skia" \
  --sdl "$HOME/Library/Caches/Yore Native/sdl3-3.4.16/install" \
  --output <ffi dir>
```

A `--bun` bundle also carries native Yoga, which `build-app.ts` builds and
caches under `~/Library/Caches/Yore Native/yoga`. The first build on a machine
needs Yoga's pinned source archive once:

```sh
curl -fsSL https://codeload.github.com/react/yoga/tar.gz/f42d532527974a4504e644f6836946ad108d4133 \
  -o yoga-f42d532.tar.gz
```

Then build and launch:

```sh
bun scripts/native/scriptc/standalone/build-app.ts calc --bun --version 0.1.0 \
  --library <ffi dir>/libyore-skia.dylib \
  --yoga-source yoga-f42d532.tar.gz \
  --bundle <out>/Calc.app <work dir>
open <out>/Calc.app
```

- `--version` is required while `package.json` has no `version`.
- `<work dir>` receives the generated source, the staged resources and the
  executable. `--bundle` must name a path that does not exist yet.
- Add `--rtc <libyore-rtc.dylib>` to carry YoreNet's WebRTC library.
- The executable is `Contents/MacOS/<Label>` (`Calc.app/Contents/MacOS/Calc`).
  Run it directly to see its log in the terminal. `YORE_NATIVE_LAUNCH_TRACE=1`
  logs the launch timings.
- The app keeps its preferences in
  `~/Library/Application Support/Yore/Profiles/<app id>`.

The build embeds the Bun that runs it. Stock Bun works, but the app's loop
then polls about every 8 ms and the build warns about it.

### Ahead-of-time builds

`--aot` (with `--bun`) has Bun compile the app to machine code ahead of time
(`bun build --compile --aot`, which Bun marks experimental). It needs a Bun
that has `--aot`: the fork Bun below. Stock Bun 1.4.x does not, and the build
refuses rather than quietly making a JIT executable.

```sh
BUN="$(vendor/bun/build.sh)"
"$BUN" scripts/native/scriptc/standalone/build-app.ts calc --bun --aot --loop appkit \
  --version 0.1.0 --library <ffi dir>/libyore-skia.dylib \
  --bundle <out>/Calc.app <work dir>
```

An AOT executable runs no code from disk: whatever a worker imports at run
time must be compiled in, or it fails with `it isn't in this executable`.
WebAssembly loaded at run time is interpreted, roughly 50 times slower than
under the JIT, which is why the bundle carries native Yoga. See
[the iOS desktop notes](superpowers/specs/2026-12-18-ios-desktop.md#wasm-and-generated-code-without-jit)
for measurements.

### The fork Bun

`--loop appkit` and `--aot` need Bun built from the pinned commit of
[codebutler/bun](https://github.com/codebutler/bun). `vendor/bun/build.sh`
prints the path of a verified build. It reuses one from its cache
(`~/Library/Caches/Yore Native/bun/<commit>/bun`; set `YORE_BUN_CACHE` to use
another cache with the same layout), and otherwise builds it. A build takes
about half an hour and needs:

- stock Bun **1.4.5** first on `PATH` (it runs Bun's own build scripts; any
  other version is refused before anything is cloned);
- LLVM 23 (`brew install llvm@23`), rustup, CMake and Ninja.

See [vendor/bun/README.md](../vendor/bun/README.md) for why the fork exists
and how it is verified. `--loop appkit` bakes `YORE_NATIVE_LOOP=appkit` into
the app and fails the build if the embedded Bun lacks the fork's idle-wait
hook.

## iOS

Yore runs on the iOS Simulator as a Bun executable compiled ahead of time
into an **iOS Bun template**: Bun's runtime built for iOS, with Skia, SDL3,
Yoga and Yore's native host linked in statically. It draws with Skia on
Metal and takes touch input, with no web views. It can run a single app or
the whole desktop. This is experimental, and it has **never run on a real
device**.

What works and what does not is recorded in
[phase 2](superpowers/specs/2026-12-18-bun-ios-phase2.md) (Calc) and
[the iOS desktop](superpowers/specs/2026-12-18-ios-desktop.md). In short: the
desktop, Start menu, Calc, Glyphs, Filer, Clock, Amp, Atlas and Terminal run;
Executor and Wine fail with an error and the desktop keeps running; YoreNet
comes online over the WebRTC linked into the template (seen on the Simulator);
camera, URL opening, file panels and PDF report themselves unavailable.

The chain has three steps, each needing Xcode.

**1. Bun for iOS.** Check out the `bun-ios` branches of
[codebutler/bun](https://github.com/codebutler/bun) and
[codebutler/WebKit](https://github.com/codebutler/WebKit), with
`BUN_WEBKIT_PATH` pointing at the WebKit checkout. Use stock Bun 1.4.5 and
LLVM 23, as for the fork Bun. In the Bun checkout:

```sh
GIT_SHA=414877b2d9eae778f93a59aa328729f4f1661a48 \
  bun scripts/build.ts --profile=ios-simulator --target=bun-profile   # build/release-ios-simulator
```

`GIT_SHA` makes the iOS runtime claim the revision of the macOS compiler
(`vendor/bun/build.sh`'s commit): Bun only compiles into a template whose
revision matches its own. A device needs `--profile=ios`
(`build/release-ios`) and a macOS compiler built from `bun-ios` too, because
the release compiler refuses the device template:

```sh
GIT_SHA=414877b2d9eae778f93a59aa328729f4f1661a48 \
  bun scripts/build.ts --profile=release-local --buildDir=build/release-macos --target=bun-profile
```

Phase 1's [build notes](superpowers/specs/2026-12-17-bun-ios-phase1.md#reproducing)
have the details and timings (a Simulator Bun took about 30 minutes, 3 CPU-hours).

**2. The template.** `scripts/native/bun-ios/build-natives.sh` builds SDL3,
Skia, Yoga and the native host for iOS and links them into the Bun runtime
from step 1:

```sh
PATH=$HOME/.cargo/bin:$PATH scripts/native/bun-ios/build-natives.sh --target sim --out <natives dir> \
  --skia "$HOME/Library/Caches/Yore Native/skia/skia" \
  --sdl-source <SDL3-3.4.16 source> \
  --yoga-source <yoga dir>/yoga-f42d532527974a4504e644f6836946ad108d4133 \
  --bun <bun-ios checkout> --bun-build <bun-ios checkout>/build/release-ios-simulator \
  --rtc-source "$HOME/Library/Caches/Yore Native/rtc/src"
```

- `--skia` is the Skia checkout inside the cache from [First setup](#first-setup).
- `--sdl-source` is the SDL 3.4.16 tarball from First setup, extracted.
- `--rtc-source` is the pinned libdatachannel and Mbed TLS checkouts that
  `build-rtc.mjs --fetch` leaves in its cache ([First setup](#first-setup)).
  They are cross-compiled into `<natives dir>/rtc` and linked in, so YoreNet
  has its peer connections on iOS, as the macOS host has them from
  `libyore-rtc.dylib`.
- `--yoga-source` is the patched source tree that
  `YOGA_SOURCE_ARCHIVE=yoga-f42d532.tar.gz bun scripts/native/scriptc/yoga/build-dylib.mjs <yoga dir>`
  leaves in its output directory.
- It needs the Rust targets `aarch64-apple-ios-sim` and `aarch64-apple-ios`,
  and Homebrew LLVM's `llvm-nm` and `llvm-strip` on `PATH`.
- `--out` must be outside the checkout. The template is `<natives dir>/template`.
  Use `--target device` with `build/release-ios` for a device template.
- To relink after a native-host change without touching a Skia checkout or
  SDL build that others share, add `--prebuilt-skia` (link the archives
  already in `<skia>/out/Ios-<target>`, no `gn gen`/`ninja`) and
  `--prebuilt-sdl` (link `<natives dir>/sdl` as installed). Copy an existing
  natives dir to `--out` first so its SDL install is there.
- It writes `<natives dir>/template.stamp.json`: the checkout's commit and a
  sha256 of every native source the template is linked from (yore-native, the
  Skia bindings, Yoga's bridge, the entry, the Skia, Yoga and libdatachannel
  pins, `build-rtc.mjs` and the two link scripts;
  `scripts/native/bun-ios/template-stamp.ts` lists them).
  `build-app.ts --ios-sim|--ios` and `build-ios-desktop.ts` refuse a template
  whose stamp differs from their checkout, naming each changed, new or removed
  file, a template with no stamp, and one replaced without its stamp.
  `--allow-stale-template` builds anyway and prints what differs.
  yore-native's macOS-only modules (`macos/`, `probes/`, `webgl.rs` and the
  binaries) are left out of the stamp, so a
  macOS-only change does not make an iOS template stale. The checkout needs
  `bun install`, because the stamp step reads zod.
- The native library has a seed of the GPU programs the desktop draws with
  linked in (`sdk/platform/native/skia/programs.bin`), which a fresh install
  compiles while it launches. A new seed needs a relink, like any native source. A Skia bump makes it stale: the app ignores it, and
  `scripts/native/program-seed.test.ts` fails until it is recorded again. Run
  the desktop once with the new template and no `skia-programs.bin`, open a
  few windows, and pass the `skia-programs.bin` it leaves in
  `Library/Caches/<bundle id>/` to `bun scripts/native/program-seed.ts`.

**3. Build and launch.** Compile with a macOS fork Bun of the same revision:
`vendor/bun/build.sh`'s Bun, or the `bun-ios` macOS build from step 1.

```sh
BUN=<macOS fork Bun>
export YORE_SKIA_FFI_LIBRARY=<ffi dir>/libyore-skia.dylib   # draws the app icon
"$BUN" scripts/native/scriptc/standalone/build-app.ts calc --bun --aot --version 0.1.0 \
  --ios-sim <natives dir>/template --bundle <out>/Calc.app <work dir>
"$BUN" scripts/native/scriptc/standalone/build-ios-desktop.ts --version 0.1.0 \
  --ios-sim <natives dir>/template --bundle <out>/Yore.app <work dir>
```

The app icon is the app's glyph on an opaque, full-bleed tile (iOS rounds
the corners), drawn at 1024 and compiled by `xcrun actool` into the bundle's
`Assets.car` and Info.plist icon keys. Drawing an SVG glyph needs a macOS
Skia FFI library ([Standalone Mac apps](#standalone-mac-apps) builds one):
`YORE_SKIA_FFI_LIBRARY`, or `--icon-library <dylib>` on either script.
Without it the build warns and the bundle has no icon.

The bundle is flat (`Calc.app/Calc`, `Calc.app/app/…`) and signed ad hoc,
which the Simulator accepts. Its bundle ID is `computer.yore.<app id>`;
the desktop's is `computer.yore.desktop`. Install and launch it with
CoreSimulator's own `simctl`:

```sh
simctl=/Library/Developer/PrivateFrameworks/CoreSimulator.framework/Versions/A/Resources/bin/simctl
"$simctl" list devices available          # pick a <udid>; create devices in Xcode
"$simctl" boot <udid> && open -a Simulator
"$simctl" install <udid> <out>/Calc.app
"$simctl" launch --console-pty <udid> computer.yore.calc
```

On Xcode 27.3, `xcrun simctl` stalled while Xcode ran its first-launch setup
(it began installing components and had not returned after 25 seconds),
while CoreSimulator's `simctl` answered at once. `scripts/native/bun-ios/build-probe.sh`
uses the same path. CoreSimulator's service is unreachable from a sandboxed
shell, so run these commands outside any command sandbox.

### On a device

Not done yet. `--ios <device template>` compiles a device executable, and
`--sign <identity>` signs the bundle with a codesigning identity; without
`--sign` a device build stops. No script embeds a provisioning profile or
entitlements, no device has been paired, and nothing has been installed.
Phase 1 lists the risks only a device settles: code signing of the compiled
code, the address space Bun reserves, and launch policy.

## Disk space

The native builds need roughly 20–40 GB in all, most of it Skia, the fork Bun
build and the iOS WebKit build. Everything is outside the checkout, so you
can delete any of it and rebuild later:

| What | Where |
|---|---|
| Skia, SDL3, WebRTC, ANGLE, Yoga | `~/Library/Caches/Yore Native/{skia,sdl3-3.4.16,rtc,angle,yoga}` |
| The fork Bun (source checkout and builds) | `~/Library/Caches/Yore Native/bun`, or `$YORE_BUN_CACHE` |
| ScriptC toolchains | `~/Library/Caches/Yore Native/scriptc-*` |
| iOS Bun and WebKit checkouts, the iOS natives and template | wherever you put them (`--out`, `BUN_WEBKIT_PATH`) |
| Built FFI libraries, work dirs, bundles | wherever you put them (`--output`, `<work dir>`, `--bundle`) |

Profiles are data, not caches: the development desktop keeps
`~/Library/Application Support/Yore Native Test`, and packaged and standalone
apps keep `~/Library/Application Support/Yore`.

## Use and quit

First-run launch shows the shared Log On panel. Accept the saved/generated name
or choose another with Shuffle; ordinary native text editing is tracked separately.
Start → **Log Off…** now supports awaited Log Off, Restart and confirmed Factory
Reset. The launcher waits for natural exit before starting the next session or
erasing the selected profile. See `blog/2026-10-05-ending-a-session.md`
for reset scope and profile locking.

Click Start, hover a category, then select an app. The same desktop startup
provides icons, wallpaper, taskbar, tray, startup items and window policy on both
hosts. Unsupported native host services fail explicitly; inclusion in the app
catalog is not a claim that every application is supported.

Close the **outer macOS window** and wait for `Clean shutdown complete` before
relaunching. Shutdown awaits application and shared service cleanup before
releasing the GPU context, filesystem and storage. There is no forced process
exit. The profile persists separately from browser data:

```text
~/Library/Application Support/Yore Native Test/desktop-profile
```

Choose another named profile without deleting existing data:

```sh
bun run native:desktop --profile "$HOME/Library/Application Support/Yore Native Test/desktop-trial"
```

To open an installed app at startup, pass its ID to the desktop launcher.
For example, `bun run native:desktop --app glyphs` opens a TypeScript app and
`bun run native:desktop --app calc` opens a bundled Wrench app. To open a Wrench
app you installed yourself, pass the same `--profile` you used to install it.
Without an explicit profile, `--app <id>` selects `<id>-profile`.

`bun run native:brush` boots the same desktop and requests Brush using its
separate `brush-profile`. Brush now mounts through the shared document-window
transaction. Real Metal tests cover pointer drawing, save/quit and fresh-process
reopen with exact file identity and PNG bytes; see the [Brush status](native-brush-manual.md).

## Diagnostics and limits

`--trace /private/tmp/native-trace.json` records bounded host input, draw and
Metal presentation diagnostics at shutdown. Tracing does not capture pixels or
perform per-frame readback. A GPU submission timestamp alone is not display
latency; measurements pair actual input timestamps with Metal presented times.

Native Text edits and saves through the shared code editor; the native Text
journey covers queued input and fresh-process reopen. Physical IME and clipboard
acceptance remain unfinished. Modal, sheet, document and grouped-window
presentation use shared policy. Native `/Home` documents support version
sessions, named checkpoints and restore through the SQLite-backed VFS; other
mounts may not support history. This launcher is a development path, not a
distributable app bundle or a claim of complete native host parity.

Teapot runs natively through a shared worker-WebGL module over ANGLE/Metal (WebGL 1,
GPU-synchronised, context loss handled); see [native WebGL](native-webgl.md) for scope.

Recorded WAV/MP3 files can now play in Amp through the shared transport and native
AudioToolbox/SDL adapters. The bundled MIDI library uses the shared synthesizers
through a Bun worker graph. See `blog/2026-10-05-amp-keeps-its-synths.md` and
`blog/2026-10-05-amp-two-audio-hosts.md` for background.

## Record a video, headless

`scripts/native/record-desktop.ts` runs the native desktop with no window and
writes it straight to a video file. The desktop draws into a CPU raster
(`scripts/native/headless-window.ts`, the same `NativeSkiaWindow` the SDL
host provides). A scenario module drives it with input the host decodes as it
decodes SDL's. ffmpeg encodes each presented frame at a fixed wall-clock rate,
and a frame that did not change is repeated. Yore's pointer is painted into
the frames from the browser's shared cursor table.

```sh
YORE_SKIA_FFI_LIBRARY=…/libyore-skia.dylib \
  bun scripts/native/record-desktop.ts --scenario demo.ts --out demo.mp4 \
  [--width 1920 --height 1080 --fps 30 --profile <dir> --paused]
```

A scenario default-exports `async (driver: RecorderDriver) => void`, with
`move`, `click`, `drag`, `type`, `key`, `wait`, `until`, `screenshot`, and
`record(on)` to leave setup out of the video. It can import desktop services
(`sdk/system/apps.ts`) directly, because they run in the same process.
Guest engines run in real time in their own workers, so a recording does too.

### Linux boot smoke

Use an already installed native profile to check the actual guest shell behind
the visible Terminal window. The scenario waits three minutes for NOMMU or ten
minutes for MMU, then fails with the
last guest console line if no prompt appears, and writes a screenshot to the OS
temporary directory on success or failure (the path is printed). Set
`YORE_LINUX_SMOKE_SHOT` to choose a path, or `YORE_LINUX_SMOKE_TIMEOUT_MS`
to override the timeout. Copy the profile first if its installed
disk must remain untouched by the smoke run.

```sh
YORE_SKIA_FFI_LIBRARY=…/libyore-skia.dylib \
  bun scripts/native/record-desktop.ts \
  --scenario scripts/native/linux-boot-smoke.ts \
  --out /tmp/yore-native-linux-boot-smoke.mp4 \
  --profile /path/to/installed-native-profile --paused
```

Limits: no display, GPU, ANGLE or speakers. Worker canvases are pixel
surfaces, audio goes to SDL's dummy driver, and window effects (genie,
dissolve), which need a GPU surface, are reported unavailable. ffmpeg must be
on `PATH`.
