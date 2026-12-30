# Running Yore Natively

Yore uses the same shell, apps, and YoreUI widget toolkit across every host:
the browser, macOS (Skia on Metal + SDL3), Linux (a Wayland desktop
environment built on Smithay + Skia), and the iOS Simulator.

The macOS and iOS hosts require a one-time setup with some long builds (Skia,
and the fork Bun at about half an hour). The
[native desktop manual](native-desktop-manual.md) covers every prerequisite step
and lists [where the caches live](native-desktop-manual.md#disk-space) (~20–40
GB outside the checkout). The commands below assume that setup is complete.

For Linux, see [Yore as a Linux desktop](linux-desktop.md).

## Host Matrix

| Host | Status | Needs |
|---|---|---|
| Browser | Supported | Bun and a modern browser |
| [macOS native desktop](#macos-native-desktop) | In development | Apple Silicon, Skia and SDL caches |
| [Standalone Mac app](#standalone-mac-app) | In development | Native setup and a Skia FFI library |
| [Standalone app, AOT](#standalone-mac-app) | Experimental | The above and the [fork Bun](../vendor/bun/README.md) |
| [Packaged desktop](#packaged-desktop) | In development | Native setup and WebRTC |
| [Single executable](#single-executable) | Experimental | The above and a fork-Bun template with natives linked in |
| [Linux desktop](linux-desktop.md) | In development | Linux with Wayland/Smithay, Skia, and fork Bun |
| [iOS Simulator](#ios) | Experimental | Xcode, iOS builds of the Bun and WebKit forks |
| [iOS device](#ios) | Experimental, never run | The above, a device, and a signing identity |

## macOS native desktop

Runs the whole desktop in a macOS window, drawn by Skia on Metal, loading
source directly from the checkout. Needs Apple Silicon, Xcode command-line
tools, CMake, Ninja, and the Skia and SDL caches
([first setup](native-desktop-manual.md#first-setup)). WebRTC and ANGLE are
optional.

```sh
bun run native:desktop
bun run native:desktop --app calc   # open an app at startup
```

If a cache is missing, the launcher names it and the command that builds it,
then stops without building or changing anything. Native app and service
coverage is still growing.

## Standalone Mac app

Packages one app, such as Calc or Glyphs, as its own `.app` with a Bun-compiled
executable. Needs the native setup and a Skia FFI library built from this
checkout ([steps](native-desktop-manual.md#standalone-mac-apps)).

```sh
bun scripts/native/scriptc/standalone/build-app.ts calc --bun --version 0.1.0 \
  --library <ffi dir>/libyore-skia.dylib --bundle <out>/Calc.app <work dir>
open <out>/Calc.app
```

`--aot` compiles the app to machine code ahead of time. `--loop appkit` makes
it sleep in AppKit's run loop instead of polling. Both need the
[codebutler/bun fork](../vendor/bun/README.md): run the script with
`"$(vendor/bun/build.sh)"` instead of `bun`. The first `--bun` build also needs
Yoga's source archive once (`--yoga-source <archive>`); the error message says
where to get it.

## Packaged desktop

Builds the whole desktop as a relocatable `Yore.app` with a compiled
executable:

```sh
bun run native:package --library <ffi dir>/libyore-skia.dylib --output <out>/Yore.app
open <out>/Yore.app
```

See [packaging the native desktop](native-desktop-packaging.md) for the FFI
build, signing, and smoke test.

## Single executable

Builds Calc, or the whole desktop, as one signed macOS file — no dylibs, no
`.app` folder, and no resources beside it. The natives (Skia, SDL, Yoga,
WebRTC, ANGLE, and the Rust core) are linked into a
[fork Bun](../vendor/bun/README.md) runtime template, and the build appends the
program and every resource to that runtime. `bun:ffi` finds the natives in the
executable itself, and resources are read from Bun's embedded filesystem.

```sh
# Once: the natives and the template (a release relink of the fork, ~1 h).
scripts/native/bun-single-file/build-template.sh --out <natives> --skia <skia> --skia-out <skia out> \
  --sdl-source <SDL3> --yoga-source <Yoga> --rtc <build-rtc cache> --angle <angle work dir> \
  --bun <codebutler/bun checkout> --bun-build <its release build dir>
T=<natives>/template
"$T" scripts/native/scriptc/standalone/build-app.ts calc --bun --version 0.1.0 \
  --single "$T" --output <out>/Calc --sign - <work dir>
"$T" scripts/native/scriptc/standalone/build-single-desktop.ts --template "$T" \
  --output <out>/Yore --sign - <work dir>
<out>/Yore --profile <directory>   # or --app calc
```

`--sign` takes a codesign identity, or `-` for ad hoc. Either way the file is
signed with the hardened runtime and the desktop's entitlements, and carries an
embedded `Info.plist` with the bundle ID and camera/microphone prompts. Check a
build with `scripts/native/bun-single-file/acceptance.sh`, which verifies the
signature and `otool -L`, runs the file alone in an empty directory with writes
outside a fresh profile denied, and checks for leaked `/Users/` paths.

## iOS

Builds a single app or the whole desktop for the iOS Simulator — a Bun
executable compiled ahead of time into an iOS Bun template, rendered with Skia
and no web views. Needs Xcode, iOS builds of the codebutler Bun and WebKit
forks, and Yore's natives linked into the template
([iOS setup](native-desktop-manual.md#ios)).

```sh
BUN=<macOS build of the fork Bun>
export YORE_SKIA_FFI_LIBRARY=<ffi dir>/libyore-skia.dylib   # draws the app icon
"$BUN" scripts/native/scriptc/standalone/build-app.ts calc --bun --aot --version 0.1.0 \
  --ios-sim <template> --bundle <out>/Calc.app <work dir>
"$BUN" scripts/native/scriptc/standalone/build-ios-desktop.ts --version 0.1.0 \
  --ios-sim <template> --bundle <out>/Yore.app <work dir>
```

A template is linked once and reused by every iOS build, so it can fall behind
the checkout. `build-natives.sh` writes `template.stamp.json` beside it with
the commit and a hash of each native source it was linked from. Both build
scripts compare that stamp with the checkout first and stop if native sources
differ (`--allow-stale-template` overrides). Check a template manually with
`bun scripts/native/bun-ios/template-stamp.ts check <template>`.

The bundle's app icon is drawn from the app's glyph (the computer glyph for the
desktop) on a full-bleed tile and compiled by Xcode's `actool` into an asset
catalog. Most glyphs are SVG, rendered via a macOS Skia FFI library
(`YORE_SKIA_FFI_LIBRARY` or `--icon-library`).

Install and launch with CoreSimulator's own `simctl` (on Xcode 27.3, `xcrun
simctl` can stall while setting up Xcode):

```sh
simctl=/Library/Developer/PrivateFrameworks/CoreSimulator.framework/Versions/A/Resources/bin/simctl
"$simctl" list devices booted                  # pick a <udid>
"$simctl" install <udid> <out>/Calc.app
"$simctl" launch --console-pty <udid> computer.yore.calc   # desktop: computer.yore.desktop
```

Yore has not run on a real iPhone or iPad yet. `--ios <template>` builds a
device executable, and `--sign <identity>` signs the bundle. No script embeds a
provisioning profile, and nothing has been installed on a device.
