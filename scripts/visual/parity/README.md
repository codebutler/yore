# Renderer parity — every window, three renderers, pixel-compared

The desktop draws through three renderers: the **DOM** renderer in the
browser, the **Skia** renderer in the browser (`?renderer=skia`, CanvasKit),
and **native Skia** on Metal (`bun run native:desktop`). This harness opens
the same scenes under each, crops every window, and ranks the windows by how
differently they render. It is a triage tool, not a CI gate.

```sh
python3 dev-server.py 8100 &      # serves both web renderers
bun run visual:parity -- --url http://127.0.0.1:8100/ --out /tmp/parity
open /tmp/parity/report.html

# A few scenes, web only:
bun run visual:parity -- --url http://127.0.0.1:8100/ --out /tmp/parity \
  --renderers dom,skia --scenes app-calc,app-filer,secondary-dialog-alert

# Bound the run: one scene may take 60 s (the default), the whole run 45 min.
# Scenes not started by the deadline are reported as skipped.
bun run visual:parity -- --url http://127.0.0.1:8100/ --out /tmp/parity \
  --scene-timeout 60 --timeout 2700

# Re-capture the web side against an existing native capture:
bun run visual:parity -- --url http://127.0.0.1:8100/ --out /tmp/parity --keep native
```

The native capture needs macOS arm64 with a GPU and a display: it opens a
visible desktop window for the length of the run. It recompiles the FFI library
when this checkout's native inputs changed (the launcher's own step,
`scripts/native/prepare-native-desktop-library.mjs`). The Skia cache itself
must match `vendor/skia/manifest.json`; see `docs/native-desktop-manual.md`.
Off a Mac, the default is `--renderers dom,skia`.

## Scenes

`scenes.ts` is the catalog and the probe. The same module runs in the page
(for both web renderers) and in the native desktop's process:

- `app-<id>`: every registry app of kind `app`, opened with `openApp`. Every
  window the launch produces is captured (Linux opens a Terminal and an
  installer, and both are captured).
- `visual-<id>`: games, wallpapers and screensavers, captured as the whole
  desktop.
- `secondary-*`: Properties, Run, the file picker, alert/confirm/prompt and
  Mail compose, opened through their openers with capture-shell's mock data.

A scene's windows are the semantic windows that appeared after it opened
(`listSemanticWindows()` before and after). They are named
`<scene>__<title-slug>` and sorted by title, so the renderers' captures line
up by file name. The probe waits for every new window's `frame()` to hold
still and puts the app's own window in front. Each driver takes one
whole-desktop screenshot per scene and crops each window at
`round(frame × scale)`.

## Keeping the three comparable

- The viewport is 1280×800 logical at scale 2 everywhere. Chromium runs with
  `--force-device-scale-factor=2` and `set viewport 1280 800 2`; native runs on
  a Retina display. The comparator refuses captures taken at different scales
  rather than diffing resampled pixels.
- The clock is pinned to 2003-09-01 09:00 UTC, and `crypto` randomness is
  reseeded before each scene. On the web this is
  `scripts/visual/init-script.mjs`, shared with capture-shell. On native,
  `capture-native.ts` installs the same pinning before any sdk module loads.
  The hostname is `VISUAL-PC`.
- The theme is light with reduced motion. On the web this comes from media
  emulation, plus the freeze sheet for DOM CSS animations. On native,
  `startNativeDesktop({ osPreferences })` pins the appearance instead of
  following macOS.
- Every scene starts on a fresh desktop: the web drivers reload the page, and
  native starts a new desktop process per scene. One profile is shared across
  scenes, the way the browser session's storage persists across reloads.
  Window placement, for one, cascades per desktop, so a desktop kept alive
  across scenes would place later windows lower than the web does.
- A scene that raises the crash screen fails with the crash's message, because
  the screen covers the desktop and its screenshot would be a picture of the
  crash.
- The native supervisor kills a child that crashes or stops making progress
  (scene timeout + 30 s). It records that scene as the failure and carries on
  with the next one.
- A run of chosen scenes (`--scenes a,b`) updates an earlier capture in place.

## Reading the report

`report.html` has a row per window and a column per renderer pair
(DOM↔Skia-web, Skia-web↔native, DOM↔native). Each cell shows the share of
pixels that differ. Ordering:

1. Size differences come first. A frame more than 2 logical px off is a
   layout difference and is shown as **Δw,h**. Smaller deltas are rounding:
   DOM frames are fractional, Skia's are exact.
2. Then rows go by worst share.
3. Volatile scenes come last.

How the diff is scored:

- pixelmatch runs at threshold 0.1 (`--threshold`) with antialiased pixels
  ignored. Glyph edges therefore show as yellow in the diff images but do not
  count.
- If the two images differ in size, both are padded to the larger one, and
  the padding counts as changed.

Flags:

- **overlapped**: another window of the scene covers part of this one. Every
  renderer captures the same overlap.
- **blank in X**: the crop is one colour, so a 0% diff there proves nothing.
- **volatile**: content that changes on every run. This covers Butler, Clock,
  the card games and every visual. These are shown, but ranked last.

"Not compared" lists scenes that errored or that a renderer refused. Skia
refuses a widget it cannot draw (`ERR_SKIA_CAPABILITY_UNSUPPORTED`), and the
report names the widget. `results.json` holds the same data for scripts.

## Known gaps

- Interaction-only surfaces are not captured: hover states, context menus,
  the Start menu, and typed input.
- The live clock in the taskbar is outside window crops, but a window that
  shows the time differs. RNG content drawn with `Math.random` is not pinned.
- Fonts match for Latin text. Native falls back to system fonts for symbols
  and non-Latin text, while browser Skia draws those as missing-glyph boxes.
- The web runs on SwiftShader and native on Metal. Record that before
  reading a GPU-path difference as a renderer bug.
