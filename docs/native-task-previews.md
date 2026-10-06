# Native task previews and taskbar controls

Follow-up to epic #1264, tracked in #1406. The shared taskbar now uses its existing
`Canvas("mirror")` contract in the Skia desktop as well as the DOM host. Native
mirrors replay the exact retained application-window scene into the destination
canvas, clipped and scaled to the requested thumbnail bounds. They do not capture
CPU pixels or create a second application view. Normal desktop invalidations draw
the visible mirror; animated minimized source content can request another frame.
There is no separate preview timer or bitmap cache in this realization.

Source and destination must belong to the same presentation target. A mirror
retains an exact tree identity; removing its node, stopping it, unmounting either
owner, or disposing the environment retires that relationship. Self and indirect
cycles are rejected. Minimized sources remain drawable through the mirror without
making the actual window visible. The capability registration has an exact,
idempotent release, including out-of-order host disposal.

The shared taskbar retains its hover delay, title, thumbnail sizing and four-edge
placement. Dock/viewport changes cancel pending placement and release the mirror.
Window notifications dismiss a preview when its selected window closes, moves off
its workspace, becomes pinned or ceases to represent the task. DOM mirror
acquisition itself can emit window notifications, so those notifications alone
must not dismiss the preview. Clicking or leaving the task releases it as before.

Vertical taskbars now give the workspace pager an automatic height and prevent
flex shrinking. Its previous horizontal `100%` height consumed the empty taskbar
area in the browser and intercepted the pointer needed to drag the taskbar.

## Verification

Reference browser revision: `ac3f9ec4c03bbbcd8b6cbb416fb45676bac0c08f`
(PR #1404, squash-merged as `d6192ef92`). Repository-pinned `bunx agent-browser`
comparisons use disposable `PreviewTest` profiles with `saver=0&welcome=0`.
Without Chromium CanvasDrawElement, both revisions retain the tooltip fallback.
With `--args '--enable-features=CanvasDrawElement'`, before/after comparisons cover
bottom, top, left and minimized right previews. Full screenshots include desktop
icons, the complete Calculator keypad, taskbar, clock and pager. The corrected
vertical layout also passes an actual browser pointer drag from left to top.
No browser runtime errors were reported.

The native test starts the normal shared desktop with SQLite storage and real
SDL/Metal rendering. SDL-queued pointer motion opens previews at all four dock
edges. Assertions cover thumbnail viewport bounds, working-area reservations,
minimized preview retention, dismissal after moving the window to another
workspace, SDL-queued pager selection, restoration, disposal, zero tracked native
resources and natural process exit. Full GPU screenshots were inspected. This is
OS-queued input evidence, not physical HID acceptance.

```sh
bun run lint
bun run format:check
bun run typecheck
bun run test
bun test scripts/renderer/
bun scripts/renderer/check-native-desktop-inventory.mjs
bun scripts/renderer/check-calculator.mjs --out /tmp/native-preview-calculator

YORE_SKIA_FFI_LIBRARY=/absolute/verified/libyore-skia.dylib \
YORE_SKIA_GPU_TESTS=1 \
  bun test scripts/native/task-previews-gpu.test.ts \
    scripts/native/window-effects.test.ts scripts/native/desktop.test.ts
```

Focused pixel and ownership controls live in `skia-window-mirror.test.ts` and
`window-preview.test.ts`. They cover hidden-source updates, stop/release, detached
subtrees, unavailable sources, invalid bounds, cycles and stale capability owners.

## Remaining acceptance

The macOS console was locked. SDL pointer capture returned `No window has focus`,
so native docking was verified through the shared edge action and retained
geometry, not claimed as a successful native drag. On an unlocked console, set
`YORE_NATIVE_POINTER_CAPTURE_TESTS=1` for the SDL capture/drag variant. Real HID,
focus loss, outside-window capture and physical display-scale changes still need
separate acceptance. The user authorized continuing without OS-input verification.

This follow-up does not close the epic's full shell milestone: native volume and
other unfinished capabilities remain tracked there. Text editing and vendored
CSS are outside this change.

Final local results: lint, formatting and configured typecheck pass; full suite
6,521 pass / 31 optional skips; renderer scripts 23 pass / 259 assertions;
inventory 94 apps / 2,327 evidence records; all 16 Calculator scenarios pass.
The SDL/Metal preview, effect and host suites pass 14 tests / 93 parent assertions,
with additional child-process assertions and natural exit. An earlier full run
concurrent with browser/GPU work had two unchanged Wren timing failures; after
closing the owned browsers, the complete suite passed in 26.40 s. No budget,
timeout or CI environment override was changed.
