# Native wallpaper and screensaver takeover

This bounded follow-up to epic #1264 implements issue #1402. It covers the
shared visual runner and native host realization, with Sonar and Starfield as
real application journeys. It does not certify the entire visual catalog.

## Ownership and behavior

The existing wallpaper Canvas remains the drawing owner. Saver mode raises
that same Canvas to `Z_LAYERS.saver + 1`; dismissal returns it to the background.
The DOM compositor retains its private screen-host takeover. Explicit shared
stacking also fixes the browser canvas's inline background z-index overriding
its saver stylesheet and hiding the stars behind the black backdrop.

The native SDL pump supplies the existing shared pointer wake protocol. It
consumes the waking pointer event, wheel, trailing release, and events during
the existing 500 ms guard. The shared keyboard broker consumes the wake key.
Text/composition events belonging to that shield are also consumed; ordinary
native editing remains a separate milestone. External file drops are rejected
while shielded. Pointer motion uses the shared cumulative 5 px threshold.

The runner owns the backdrop mount, keyboard receipt, pointer listener,
context-menu guard and guard timer. Session disposal releases all of them,
cancels pending setup, suppresses preview reopening/idle rearming, and attempts
independent cleanup after a failure. Pending visual starts are cancellable;
late module settlement cannot revive a stopped visual or retire a replacement.
Repeated session setup resets the saver timeout to its default before applying
that profile's saved configuration.

Wallpapers read semantic obstacle kinds (`window`, `taskbar`, `icon`). The DOM
backend owns its selectors; native reads current retained geometry. Sonar no
longer reaches `document` in the native host. Existing Snow and Invaders callers
use the same kinds. Native obstacle punching remains explicitly unsupported.

Existing policy is preserved: a saver replaces the active wallpaper, and the
wallpaper observer clears its persisted choice when it becomes inactive. It
does not automatically resume that wallpaper after dismissal.

## Verification

Use the ordinary native setup in `native-desktop-manual.md`, then:

```sh
YORE_SKIA_FFI_LIBRARY=/absolute/path/to/libyore-skia.dylib \
YORE_SKIA_GPU_TESTS=1 \
  bun test scripts/native/screensaver-gpu.test.ts scripts/native/desktop.test.ts

bun test shell/screensaver-runner.test.ts \
  shell/screensaver-runner-ownership.test.ts \
  sdk/system/apps/internal/app-runtime.test.ts \
  sdk/platform/desktop-obstacles.test.ts
```

The GPU regression uses actual shared boot and Metal presentation. It opens
Calculator over Sonar, checks full-screen opaque-black coverage plus visible
stars, wakes Starfield through SDL-queued pointer input, verifies the waking
click and guard click leave Calculator unchanged, then verifies normal input.
It repeats with a queued key, checks retained focus, and closes with an active
saver. A second session in the same process checks owner replacement; a fresh
process restores persisted Sonar and verifies nine icon obstacles and one
taskbar. Every native session disposes naturally with zero tracked resources.
Without the library/GPU flags, that regression skips and is not native proof.

Browser comparison uses repository-pinned `bunx agent-browser` against merged
baseline `4815b786d` and this branch, with `?user=SaverTest&welcome=0` (the saver
is deliberately enabled). Set saver timeout to Never, open Calculator and
Sonar, activate Starfield, wake it, and click Calculator again. Both revisions
preserve Calculator's 202 × 290.296875 frame at (120, 80), all nine desktop
icons and the complete taskbar. The baseline shows black takeover; this branch
shows the actual stars. Wake clicks do not enter Calculator digits; a later
click does. Animated wallpaper phases and live clock values are not pixel
identity claims. PR attachments contain the inspected full screenshots.

## Remaining acceptance

Physical HID, locked-console behavior, multi-display changes and IME are not
established by SDL-queued input. Physical input verification was explicitly
deferred. This work does not change volume/audio, Cyber FX, vendor CSS or the
parallel Text editor work.

Matrix exposed missing halfwidth Katakana coverage in the native mono font
path. Its native launch fails visibly instead of substituting glyphs; that is
still catalog/font work. Native toy obstacle punching is also unsupported.
These gaps keep full catalog acceptance and the broader epic shell-workflows
checkbox open.

## Recorded checks (2026-10-05)

- Lint, formatting and configured typecheck/boundary gates pass.
- Full suite: 6,515 pass, 31 optional skips, no failures. Budgets unchanged.
- Real native saver/host suite: 11 pass, 76 parent assertions; the child
  journey additionally checks pixels, wake input, lifetimes and persistence.
- Renderer scripts: 23 pass / 259 assertions. Native inventory: 94 apps /
  2,327 evidence records. Calculator acceptance: all 16 scenarios pass.
