# Bun `--aot` on iOS, phase 2: Calc on the Simulator

Date: 2026-12-18. Base: `origin/main` at `504e4864f9`. Scratch and logs:
`/Users/eric/Code/standalone-check/perf/ih-*`.

Follows [phase 1](2026-12-17-bun-ios-phase1.md), which ran the Bun runtime
ahead of time on the Simulator with no UI. Phase 2 runs Yore's real Calc. It is
built from the packaged Wrench `.wap` by `build-app.ts calc`. The window is UIKit,
drawn by Skia on Metal, and takes touch input. There are no web views.

## Result

| Step | Result |
|---|---|
| Yore's natives for iOS | **Yes, Simulator and device.** `scripts/native/bun-ios/build-natives.sh` builds SDL3, Skia, `libyore-skia.a`, `libyore-yoga.a` and `libyore_native.a` statically. It links them into the iOS Bun template for `aarch64-apple-ios-sim` and `aarch64-apple-ios`. Template sizes: 152,511,520 B (Simulator) and 152,263,584 B (device). |
| An `ios-app` platform root | **Yes.** `shell/platforms/ios-app/` gives one full-screen window that follows the safe area, rotation and resizes, at the device scale. Every seam iOS lacks fails with a named "unavailable … on the iOS app" error. `shell/platforms/seams.ts` has an `ios-app` column. |
| `build-app.ts calc --ios-sim <template>` | **Yes.** It produces a signed `.app` that the Simulator installs and launches. `--ios <template>` compiles the device executable, but its bundle needs `--sign <identity>` (see "Device"). |
| Calc works | **Yes, Simulator.** Tapping 1 2 × 3 = shows 36. Rotation relays out within the landscape insets, and turning back to portrait gives a pixel-identical frame. Background and foreground keep the process and its state, and no frames are drawn while hidden. |
| On a device | **Not run.** `devicectl list devices` lists only the simulated iPhone, and signing needs an identity that was not used. |

## SDL3, not UIKit directly

The macOS standalone path already runs on SDL3 through `yore-native`'s
`input` feature. SDL3 3.4.16's UIKit backend provides what iOS needs, behind
the calls the macOS root already makes:

- `UIApplicationMain`, through `SDL_RunApp`. `entry.c` makes that the
  executable's entry point, so Bun's `main` runs inside the UIKit app's
  lifecycle.
- The Metal-backed view.
- Touches with direct-device fingers.
- Safe-area insets in `SDL_GetWindowSafeArea`.
- Rotation as window resizes.
- Background and foreground as `SDL_EVENT_WILL_ENTER_BACKGROUND` / `…FOREGROUND`.

Writing these against UIKit directly would have given a second native host to
keep in step with the first. The cost of SDL is that its UIKit backend has no
popup windows. So iOS draws one surface with `createSkiaDesktopEnvironment`,
as the browser's `?renderer=skia` and the Bun desktop do. Menus and popovers
draw inside that surface rather than in native popups.

## What changed

**Natives** (`sdk/platform/native/yore-native`, `scripts/native/bun-ios/`):

- Touch input goes through the native event queue as event 39: x, y in points,
  phase, finger and pressure.
- The safe area is reported through `displayBounds().safeArea`.
- The Simulator presents through Metal.
- SDL's `SDL_TOUCH_DEVICE_DIRECT` is 0, not 1; with 1, no touch arrived.
- `build-natives.sh` builds the libraries and relinks the template with
  `-e _ios_entry`. It exports the `ys_`/`yore_`/`yp_`/`YG`/`SDL_` symbols that
  `bun:ffi` resolves through `dlopen(process.execPath)`.
- `relink-ios-template.sh` keeps compact unwind and the unwind sections. A
  linked library that throws and catches inside itself (Skia's ICU, Yoga)
  otherwise reaches Bun's terminate handler.

**Shared code:**

- `shell/platforms/unavailable.ts`: a standalone root names itself in the
  seams it lacks, as "the macOS app" or "the iOS app".
- `createSkiaDesktopEnvironment({ layout })`: the caller picks the layout
  engine. iOS uses the statically linked native Yoga, not wasm in a worker.
- `sdk/platform/touch-gestures.ts` maps fingers onto the desktop's pointer and
  wheel. A tap is a primary press. A drag past the slop becomes a pan, sent as
  wheel deltas. A second finger cancels the press. It is generic and knows
  nothing about which app is running.
- `DesktopInputRouter`: when a touch lifts, the router sends `pointerLeave`
  to the root it pressed, so the last-tapped button does not stay hovered.
  A mouse release still hovers.
- `window-placement.ts`: if a window is maximized before its size arrives,
  the centring observer stops, so the window stays maximized. Phone-class
  displays place windows maximized.

**The iOS root** (`shell/platforms/ios-app/`):

- `run.ts` and `bindings.ts` start the packaged session the way macOS does.
  Bindings marked `macOnly` in the service table (menu bar, Dock, file panels,
  open-with) are left out.
- `presentation.ts` keeps the one window fitted to the display minus the
  safe-area struts. It acquires a drawable only while the app is shown.
- `input.ts` turns SDL events into router samples. It releases only a capture
  it took, because `SDL_CaptureMouse` is unsupported on iOS and would throw
  when the app goes to the background.

**Build:**

- `build-app.ts --ios-sim <template>` and `--ios <template>` compile with a
  macOS Bun into the iOS template (`bun-ios-launcher.ts`).
- `ios-bundle.ts` writes the `.app` and its `Info.plist`, then signs it. A
  Simulator bundle is signed ad hoc. A device bundle requires
  `--sign <identity>`; without it the build stops with an error.

## Evidence

All results are from the Simulator: iPhone 17 Pro, iOS 26.5 runtime,
402×874 pt at 3×. Taps were sent through the Simulator's HID interface
(`ih-simhid`), not by calling app code.

- **Scale:** screenshots are 1206×2622 px. The window starts at 62 pt (the
  status-bar inset), and the bottom 34 pt are reserved. Pixel text is crisp
  at 3×.
- **Taps:** 1 2 × 3 = shows 36. This was repeated three times, the last on
  the final tree.
- **Rotation:** in landscape the window is inset 62 pt left and right and 20 pt
  at the bottom, and the keypad relays out. Turning back to portrait gives a
  frame identical to the first.
- **Background and foreground:** the PID is unchanged and the display keeps
  its value. The `framesAcquired` count is 5 when the app is hidden and still
  5 when it is shown again.
- Rotation and background/foreground were run on the build before
  `origin/main` was merged (`ih-calc-ios2`). The 36 tap was repeated on the
  final tree.

**Launch and memory, interleaved.** Machine: M1 Pro, 10 cores, 32 GB,
macOS 27.0, load average 5–14. Each round launches macOS AOT Calc and then iOS
AOT Calc. Round 0 is a warm-up and is not counted. The macOS build loads
`libyore-skia`/Yoga as dylibs and runs the AppKit loop. The iOS build is
static and runs on the Simulator. `firstAppFrameMs` is measured from
process start to the first presented app frame (`YORE_NATIVE_LAUNCH_TRACE=1`).
Footprint is `footprint` at the end of each round.

| Round | macOS first frame | iOS first frame | macOS footprint | iOS footprint |
|---|---|---|---|---|
| 1 | 318 ms | 230 ms | 96 MB | 79 MB |
| 2 | 537 ms | 596 ms | 97 MB | 78 MB |
| 3 | 318 ms | 248 ms | 96 MB | 79 MB |
| 4 | 293 ms | 228 ms | 96 MB | 79 MB |
| 5 | 288 ms | 226 ms | 96 MB | 78 MB |
| 6 | 290 ms | 242 ms | 96 MB | 79 MB |
| median | 305 ms | 236 ms | 96 MB | 79 MB |

Round 2 was slow on both sides at the same time, which points to host load.
These are two different stacks on one Mac, so they show that iOS is not behind
macOS. They are not a device number. A Simulator footprint is not a device
footprint.

**Renderer checks.** The shared renderer changes are the layout-engine
option and the router's `pointerLeave`. They were checked three ways:

- **Native Glyphs driver.** Two interleaved pairs, control `origin/main`
  against this branch. Damage verify and output-damage verify were seeded in
  the profile. In every segment the drive's damage verify reports
  `mismatches: 0` and `shiftedMismatches: 0`. In each run, the output-damage
  oracle checked 5 clipped frames, and all 5 were `verified: "match"`. `shotdiff` gives 0 px on all 18 shots in both
  pairs, and control-against-control is also 0.
- **Browser `?renderer=skia`.** Calc opens centred as before. A mix of mouse
  clicks and CDP touch taps gives 36.
- **macOS standalone Calc** still builds and presents its first frame.

## Device

The device template links. `build-app.ts calc --ios <template>` compiles Calc
into a 204,043,858-byte arm64 executable for platform iOS (minos 18.0) that
keeps `LC_ENCRYPTION_INFO_64`. The compiler must be the macOS Bun built from
`bun-ios` (`build/release-macos`, with phase 1's `b490720349`). Phase 1
found that the release Bun's Mach-O writer refuses that load command. The build then stops at bundling:
a device bundle requires `--sign <identity>`. No identity or provisioning
profile was used, so nothing was signed or installed. No device is attached.

## What is left

- **On a device:** run it, then measure launch, footprint and touch latency.
- **App icon:** the `.app` has none.
- **Gestures:** no fling or long press. A long press could become a secondary
  press.
- **Missing seams on iOS:** opening URLs, file panels and PDF. Each fails with
  its named "unavailable" error.
- **Idle wait:** on a still screen the iOS root polls on a short timer. The
  macOS app's native idle wait has no iOS port yet.
- **Mobile frame edge:** a maximized window's frame still reports edge 1.
- **Revision:** as in phase 1, the template claims the compiler's revision
  (`GIT_SHA`).

## Reproducing

```sh
PATH=$HOME/.cargo/bin:$PATH scripts/native/bun-ios/build-natives.sh --target sim --out <dir> \
  --skia <prepared Skia> --sdl-source <SDL3 3.4.16> --yoga-source <yoga-<rev>> \
  --bun <bun-ios checkout> --bun-build <its build/release-ios-simulator>
<macOS release bun> scripts/native/scriptc/standalone/build-app.ts calc --bun --aot \
  --ios-sim <dir>/template --version 0.1.0 --bundle <out>/Calc.app <out>/work
simctl install <udid> <out>/Calc.app && simctl launch --console-pty <udid> computer.yore.calc
```
