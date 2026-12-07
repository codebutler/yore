# Atlas trackpad gestures (Apple Maps feel)

**Issue:** #2705

Goal: Atlas's map answers a Mac trackpad the way Apple Maps does. Two-finger
scroll pans 1:1 (momentum included, since macOS sends it as scroll events),
pinch zooms continuously around the cursor, a physical mouse wheel zooms
around the cursor, drag and double-click stay as they are, touch screens pan
with one finger and pinch with two. No rotation.

## What the toolkit already has

The toolkit's wheel sample (`WidgetEvent` "wheel", `sdk/platform/renderer/types.ts`)
already carries `deltaX`, `deltaY`, `unit` (pixel/line/page) and
`modifiers.ctrl`. Chromium and Firefox deliver a trackpad pinch as a
ctrl + pixel wheel whose `deltaY` is −100·ln(scale step), so those browsers
need nothing new. Pointer samples carry `pointerId` and `pointerType`, and the
map canvas already `ownsTouch()`, so touch pinch is the app's to track.

Missing:

1. **Safari's pinch.** Safari sends `gesturestart/change/end` (a cumulative
   `scale`) instead of a ctrl-wheel. Add one optional closed field to the
   wheel sample, `pinch?: true`, set only when the host *knows* the sample is
   a pinch, with `deltaY` in the same −100·ln(step) convention. The DOM
   renderer turns each gesture event into such a sample (the per-event ratio
   of Safari's cumulative scale); a consumed sample prevents Safari's page
   zoom, an ignored one leaves it alone. The browser Skia desktop does the
   same on its canvas. `DesktopWheelSample` gains the same field so the
   remote and Skia routes carry it. Not fabricated: `modifiers.ctrl` stays
   what the keyboard says.
2. The DOM desktop's admission listener called `router.wheel` without
   modifiers; pass them.

Native macOS host: SDL3's `SDL_EVENT_PINCH_UPDATE` (driven by Cocoa's
`magnifyWithEvent:`) is wired into both the `macos-helper` wheel observation
(`kind: 4`, `unit: 1`, `pinch: true`) and `metal.mm` (`kind = 5`,
`values[14] = 1`), emitting `DesktopWheelSample` with `unit: "pixel"`,
`pinch: true`, and `deltaY = -100 * ln(scale)`.

## Atlas

`apps/atlas/map-gestures.ts` (pure, bun-tested):

- `WheelClassifier.classify(sample, t)` → `pan(dx, dy)` / `zoom(factor)`.
  Rules, in order:
  1. `pinch` or ctrl → continuous zoom, `exp(-deltaY / PINCH_RATE)` (line or
     page units count as a notch instead), clamped per event.
  2. `unit` line/page → mouse notch zoom.
  3. Pixel units: a *session* (events closer than `SESSION_GAP_MS`) keeps the
     class its first deciding event gave it, so momentum tails stay pans.
     Mouse when every delta is a multiple of 4.000244140625 (the macOS
     Chrome/Safari wheel quantum) or when the session opens with a vertical
     jump of ≥ 50 px (Windows/Linux notches: 100, 120, 53…). Trackpad when
     `deltaX` is non-zero without shift, or otherwise.
  Undecidable: a smooth-scrolling mouse that emits small, vertical-only pixel
  deltas reads as a trackpad and pans.
- `zoomAround(view, size, sx, sy, factor)` — the zoom keeping the world point
  under (sx, sy) fixed; `pinchStep(prev, next)` — two-finger midpoint, scale
  and pan.

`map-canvas.ts`: the wheel handler routes through the classifier (pans by
`-deltaX, -deltaY`); touch pointers are tracked by id, a second finger turns
the gesture into a pinch (cancelling a flag/route/highlight drag), lifting one
returns to a one-finger pan.

## Verify

- `bun test apps/atlas/map-gestures.test.ts` with recorded sequences.
- agent-browser on DOM and `?renderer=skia`, CDP `Input.dispatchMouseEvent`
  `mouseWheel`: ctrl+pixel (pinch), deltaX/deltaY pixel scroll (pan), and the
  mouse quantum (zoom); the lon/lat under the cursor is read back to prove the
  point stays fixed. A window capture listener checks `defaultPrevented` over
  the map (true) and elsewhere (false).
- Help: "Moving around the map".
