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

## Use and quit

First-run launch shows the shared Log On panel. Accept the saved/generated name
or choose another with Shuffle; ordinary native text editing is tracked separately.
Start → **Log Off…** now supports awaited Log Off, Restart and confirmed Factory
Reset. The launcher waits for natural exit before starting the next session or
erasing the selected profile. See [session lifetimes](native-session-lifecycle.md)
for reset scope, profile locking and verification.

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
reopen with exact file identity and PNG bytes; see the [Brush status](native-brush-manual.md)
and [presentation evidence](native-window-presentation.md).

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
through a Bun worker graph. See [native MIDI playback](native-midi.md) and
[audio-file playback](native-audio-files.md) for verified behavior, commands and
remaining limits.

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
