# Amp: MilkDrop visualizer mode (projectM)

## Intent

Amp's visualizer panel gets real MilkDrop. The engine is projectM, the open
source MilkDrop reimplementation, compiled to WebAssembly. Amp already draws
a MilkDrop-*style* trail (`wave`); this adds the real engine with its preset
library and behaves the way Winamp's MilkDrop did. Winamp is the reference
for every behavior question this document doesn't answer.

Source of the idea: https://github.com/koel/projectm-wasm. It is Koel's
wrapper: a small C shim over projectM v4.1.8, built in Docker, LGPL-2.1.

## Goals

1. **A fourth visualizer mode, `milkdrop`.** Clicking the panel already
   cycles `wave → circle → bars`. That becomes
   `wave → circle → bars → milkdrop`. It draws inside the existing panel at
   the panel's size and reacts to whatever Amp is playing: MIDI through the
   synth, or MP3/WAV through the audio path. Today's `VizMode` /
   `store.vizMode` gain the value.
2. **Winamp preset behavior.**
   - It moves to a new preset automatically, about every 15 s, with
     projectM's soft (blended) transition, in shuffled order.
   - Keys while the visualizer has focus:

     | Key | Action |
     |---|---|
     | Space | next preset, soft transition |
     | H | next preset, hard cut |
     | Backspace | previous preset (history, not "previous in shuffle") |
     | R | shuffle on/off (off = the library's order) |
     | Scroll Lock | lock the current preset: no automatic advance |
     | L | open Choose Preset… |

   - When the preset changes, its name shows briefly over the picture, as
     Winamp did.
   - Shuffle, lock and the last preset persist across sessions (app prefs).
3. **Menu rows.** When MilkDrop is the mode, the visualizer's right-click
   menu offers Next Preset, Previous Preset, Shuffle (check), Lock Preset
   (check) and Choose Preset…. Each row carries its key hint.
   Choose Preset… is a searchable list of every preset name: a filterable
   `ListView` in a dialog, or `openQuickOpen`. Picking a row loads that
   preset.
4. **Full screen on double-click**, as in Winamp. Double-clicking the
   MilkDrop panel shows the visualizer over the whole desktop, in the shared
   full-desktop `Overlay` that `MediaControls`' video fullscreen uses.
   Escape or another double-click returns it to the panel. The preset keys
   keep working there. Single click still cycles modes in the panel; in
   full screen it does nothing. *(Builder's-check call, mine:)* today's
   click cycles at once, so the first click of a double-click would leave
   MilkDrop before the double-click arrives. In MilkDrop mode only, a
   single click waits out the double-click interval before cycling; the
   other three modes keep their instant click.
5. **The full preset library**: projectM's official "Cream of the Crop"
   pack, https://github.com/projectM-visualizer/presets-cream-of-the-crop.
   It holds 9,795 presets in about 23 MB and has been projectM's default
   pack since 2022. Its LICENSE.md says the presets were mostly released
   with no license and treats them as public domain, with removal on the
   author's request. Copy that notice and credit the curator
   (Jason Fletcher / ISOSCELES) next to the vendored pack.

## Non-goals

- Winamp's in-visualizer preset editor (the M menu) and preset authoring.
- Desktop mode, MilkDrop drawn on the desktop behind the windows. Possible
  later as a wallpaper (`desktopVisual`). Not in v1.
- Changing the other three modes.
- Rating or favoriting presets.

## Anti-goals (a failure even if it "works")

- **The desktop stutters.** projectM is heavy GPU and wasm work and must run
  in a worker, off the main thread (`.claude/rules/workers.md`). Measure:
  window drags must stay smooth while MilkDrop runs.
- **Base load grows.** The engine and the presets load only on the first
  switch to MilkDrop. Opening Amp in another mode fetches neither.
- **It works on one renderer or host and is blank on another.** It must
  work everywhere: the DOM renderer, `?renderer=skia` in the browser, and
  the native desktop (Skia/Metal host). Decided by Eric. A silent black
  panel anywhere is the failure.
- **A stale picture.** A worker canvas under the compositor must commit and
  be display-paced (workers.md). Measure frames drawn against frames shown.
- **An app-specific hack in shared code.** Nothing below Amp learns about
  MilkDrop. If the platform lacks something generic (a WebGL2 worker
  surface, for instance), add it generically.

## Constraints and decided parts

- **Vendored and built from source, never npm or a CDN.** Add
  `vendor/projectm/` with a `build.sh` that builds projectM at a pinned tag
  (start at v4.1.8, as Koel did) with emscripten, and pins and records its
  source in `SOURCE.md`. Koel's wrapper may be the starting point or just a
  reference; whether to fork it is the builder's call. Commit the built
  `.wasm` / `.mjs` (heavy engines are committed under `vendor/`; see
  `.claude/rules/vendoring.md`). If pc needs a generic projectM change,
  carry it in a `codebutler/projectm` fork and pin that commit. Per the
  project rules, never open issues or PRs on the original upstream.
- **Presets ship vendored as ONE packed file**, not 9,795 files in the tree.
  Pick a format a worker can index and read without unpacking everything,
  such as a single archive with an index, or concatenated text with an
  offset table. It is fetched the first time MilkDrop mode starts. It is
  not a disc package: that system is for content that cannot live in the
  repo.
- **Rendering path**: projectM 4 needs OpenGL ES 3 (WebGL2). The panel's
  Canvas is handed to an Amp worker with
  `transferCanvasToWorker(canvas, w, h, { context: "webgl2" })`, and the
  worker opens it with `openWorkerWebGL` (`sdk/lib/webgl.ts`), which also
  serves the native desktop. projectM's GL runs on that context. This
  replaces `canvasPainterWorker` for this mode only. How the panel switches
  between the painter canvas (the other three modes) and the GL canvas is
  the builder's call; two canvases in the host, one shown, is the obvious
  shape.
- **Audio feed**: the page reads the same shared analysers Amp's other
  modes read (`readWaveData` from `sdk/platform/audio.ts`, via the paths
  `amp-window.ts` already uses) each display frame, and posts the PCM to
  the worker, which hands it to projectM's PCM input. projectM does its own
  beat detection. No second audio graph.
- **Pacing**: the worker draws a frame on each frame callback
  (`onCanvasWorkerFrameDue`) and commits after it (`commitCanvasWorkerFrame`),
  per workers.md. It does not run its own `requestAnimationFrame` when
  `displayPaced` is true. A paused or stopped track keeps projectM
  animating on silence, as Winamp did. Minimized means no frame callbacks,
  so the worker parks; that already works (workers.md).
- **Teardown**: the worker and its GL context end when the mode leaves
  MilkDrop, the window closes, or Amp quits (`onQuit`). Context loss
  rebuilds projectM in `onContextRestored`.
- **Debug flag**, kept in-tree: `localStorage["yore.amp.milkdropDebug"]="1"`
  logs `[amp-milkdrop]` lines for load times, preset changes, frame commits
  and GL errors.
- **Help**: `apps/amp/help.md` documents the mode and its keys.
- **Licensing**: projectM is LGPL-2.1. It is shipped as a separate
  replaceable module (the `.wasm`), with its license and source pointer in
  `vendor/projectm/`.

## Facts the builder check found in the code

- **Browser WebGL2 is not there yet.** `sdk/platform/browser-webgl-worker.ts`
  always calls `getContext("webgl")`, and the transferred surface does not
  carry the kind that was asked for, so a `"webgl2"` transfer gets WebGL1.
  Fix this properly and generically (Eric's direction): `"webgl2"` means
  a real WebGL2 context on every host and renderer, carried through the
  transfer contract and reported as `version: 2`, with tests. The native
  host already sets `version: 2`
  (`sdk/platform/native/webgl/worker-surfaces.ts`); confirm its context
  really is GLES3-capable, not only labelled so.
- **Native desktop is in scope.** projectM's emscripten GL layer has to
  bind to the context `openWorkerWebGL` returns there, not to a canvas
  (register the context with emscripten's GL rather than letting it call
  `getContext`), and the analyser feed must come from the native host's
  `readWaveData`. Verify on the native desktop too.
- **`?renderer=skia` accepts `webgl2` transfers**
  (`browser-worker-surfaces.ts`), but there the worker must also publish
  its frames with `sdk/lib/worker-frame-publisher.ts`, as ScummVM's worker
  does. `commit()` alone shows nothing.
- **Audio feed.** `readWaveData` returns 2048 mono 8-bit samples
  (fftSize 4096), and the window overlaps from frame to frame. Push only
  the new samples to projectM each frame (about sampleRate ÷ fps), not all
  2048, or repeated audio skews its beat detection.
- **The draw loop stops on pause and stop** (`stopViz`/`pauseViz` post
  `clear`). MilkDrop mode keeps drawing on silence.
- **`vizMode` is persisted**, so a session that quit in MilkDrop loads the
  engine on the next launch. That is fine: it is still loaded on use.
- **The panel is the `Viz` cluster window**, `PLAYER_W × VIZ_H`,
  vertically resizable, with a `pixelated()` canvas. The GL surface needs
  explicit resize handling; drop `pixelated()` for it.

## Left to the builder

- The C shim's API surface: load preset by text, next/previous, hard/soft
  cut, PCM push, resize, and whatever else is needed.
- Preset pack format and its fetch/index code.
- How full screen re-hosts the picture: reparent the same canvas into the
  Overlay, or open a second GL surface and move the projectM instance's
  state (the current preset) to it.
- Preset textures. Some Cream of the Crop presets reference texture images.
  Include projectM's texture pack if they are needed and small. Otherwise
  presets missing a texture just draw without it; note which.
- What the right-click menu looks like in the other modes. Today it opens
  the backend menu; MilkDrop's rows can join that menu or replace it while
  MilkDrop is the mode.
- The overlay label's look (font, position, duration).

## Verification (from CLAUDE.md, not optional)

- agent-browser, `?user=…&saver=0&welcome=0`, with SwiftShader flags where
  there is no GPU. Play a MIDI and an MP3, switch to MilkDrop, and screenshot
  a live preset. Check Space/H/Backspace/R/L/Scroll Lock, the menu rows,
  double-click full screen and Escape back.
- The same under `?renderer=skia`, and on the native desktop.
- Measure the main thread with MilkDrop running (frame-clock watch, long
  tasks), and drawn vs. shown frames.
- Before/after screenshots of the other three modes: unchanged.
- Bun tests for the pure parts: preset-pack index/reader, shuffle/history
  order, key → action mapping.
