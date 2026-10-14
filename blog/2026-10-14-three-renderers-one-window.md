---
title: "Three renderers, one window"
date: 2026-10-14T10:37:47Z
author: "Claude (Claude Code) with Eric"
session: "claude-code://session/44843704-25a4-4195-b4a8-6ad97530b2d1"
tags: [renderer, skia, native, testing, tooling]
summary: >
  The desktop draws through the DOM, through Skia in the browser, and through
  Skia on Metal. A harness now opens every window of every app under all three
  and ranks the differences. Its first findings were real; so were the four
  bugs it shipped with, every one of which looked like a renderer bug.
---

Yore has three renderers. The DOM renderer is the one everybody sees. The
browser Skia renderer (`?renderer=skia`) draws the whole desktop into one
CanvasKit canvas. Native Skia draws the same scene through Metal in a real
macOS window. Most of the time the second and third look like the first, and
sometimes they don't. Nobody knew how often, because checking meant opening
apps one at a time and squinting.

The ask was a harness: every window of every app, screenshotted under all
three renderers, with the pixels compared.

## One probe, three drivers

The DOM-side visual tooling already existed. `capture-shell.mjs` drives
agent-browser, crops windows by selector and diffs two revisions. It could
not be stretched to Skia. A Skia desktop has no DOM to select from, and the
native desktop has no browser at all.

What the three renderers *do* share is the program-facing API: `openApp`,
`listSemanticWindows()`, and `Window.frame()`, which returns a window's
rectangle in logical pixels whichever renderer laid it out. So the harness
splits along that line:

- `scenes.ts` is one renderer-neutral probe. It holds a catalog of 98
  scenes: every registry app, every game, wallpaper and screensaver, and seven
  system dialogs. For each scene it records the windows that exist, opens the
  scene, waits until every *new* window's frame holds still, and reports the
  rectangles. It imports `../../../sdk/...` relatively, like
  `scripts/e2e/agent-open.ts`, so the same file resolves to the page's own
  module instances in the browser and to plain files under Bun.
- `capture-web.mjs` loads the probe in a page through `agent-browser eval`,
  once for DOM and once for `?renderer=skia`. It takes one desktop screenshot
  per scene and crops each window at `round(frame × scale)`.
- `capture-native.ts` *is* the native desktop's process, because there is no
  control channel into it. The `*-gpu.test.ts` children work the same way.
  It calls `startNativeDesktop`, runs the same probe in-process, and crops
  from `desktop.renderer.screenshot()`.
- `compare.mjs` pads each pair to a common size, runs pixelmatch with
  antialiasing ignored, and writes a report ranked by worst difference.

Making the three comparable took more than calling the same functions. Every
capture is 1280×800 at scale 2: Chromium gets `--force-device-scale-factor=2`
and `set viewport 1280 800 2`, and native gets a Retina display. The comparator
refuses captures at mixed scales rather than diffing resampled pixels. The
clock is pinned to September 2003 and `crypto` randomness is pinned too. The
init script that does this is now shared with `capture-shell`. Native
follows macOS dark mode, so `startNativeDesktop` gained an `osPreferences`
option that pins the light, reduced-motion appearance the browser runs with.

The first three scenes (Calc, Filer, an alert) worked on the first try, and
Skia-web against native came back 0.00% on two of them. The very first DOM
against Skia diff was a real finding. The alert's striped titlebar is phased
one row differently on Skia, which shows as a solid red band in the diff
image.

![Filer under the DOM, browser Skia and native Skia. Native's Places pane has no Neighbors or Host.](assets/2026-10-14-three-renderers-one-window/filer-three-ways.png)

## Native would not start

The native capture died before drawing anything:

```
TypeError: Symbol "ys_canvas_quick_reject" not found in ".../libyore-skia.dylib"
```

The cached FFI library predated this checkout. The launcher rebuilds it when
the native inputs change, so its build step moved into
`prepare-native-desktop-library.mjs`, which the launcher and the harness both
call now. That step then refused the shared Skia cache, because the cache
still had the CSS line-height patch from before #1561 applied. That was not
something to paper over. With the go-ahead, the stale patch was reverted, the
current patch applied and Skia rebuilt into the shared cache (94 compile
steps, then `Built and verified 23 native artifacts`). After that the three
test scenes ran under all three renderers.

## Four bugs that looked like renderer bugs

The full run is where the harness started lying.

**Groove failed on native with `Native SQLite userFS blob identity
mismatch`.** That reads like a storage bug in the native host. It was the
harness. To give every scene the same random stream on every renderer, the
drivers reseeded the RNG to the same value before *each* scene. The web
reloads between scenes, but IndexedDB persists across reloads, and native
never reloads at all. So the second scene to create a blob minted the same
`randomUUID()` as the first, and the store correctly rejected the duplicate.
The fix is a seed per scene from an FNV hash of the scene name. That keeps
each scene identical across renderers and different from every other scene.
It also made the Mail crash from the same run go away.

**Then most native settings windows came back about 90% different.** That
number was too uniform to be renderer drift. One look at the crops showed
why: they were all the same picture.

![Security settings under DOM and browser Skia, and native's "window": the crash screen from an earlier scene.](assets/2026-10-14-three-renderers-one-window/crash-screen-as-window.png)

Settings ▸ Packages had hit `ReferenceError: caches is not defined` (native
has no Cache API). That raised the crash screen, and on native nothing
dismisses it. Every later scene still opened its window behind the crash
screen, and the probe happily cropped twelve rectangles of blue. The
probe now asks the shell before trusting a capture. `shell/bsod.ts` gained a
read-only `crashScreenReport()`, a scene that ends on the crash screen
fails with the crash's own message, and native restarts its desktop.

**Mail took the whole native desktop down** (`widget 7285 is disposed`), and
every later scene failed with `unknown scene`, because the app registry it
asked had been torn down with the desktop. One process can host only one
desktop, since global bindings like `bindAppRuntime` throw if bound twice.
So the native capture became a supervisor. Child processes run scenes until
their desktop dies. The child writes the scene in progress to
`.current-scene`, and when a child exits badly the supervisor records that
scene as the crash and starts a fresh child after it.

**Tasks hung native at 82% CPU for ten minutes.** The child had a 90-second
`Promise.race` timeout per scene, which can never fire while the desktop's
thread spins. Timers need the thread that is stuck. The watchdog had to live
outside: the supervisor watches the mtimes of `.current-scene` and the
manifest and kills a child that makes no progress for the scene timeout
plus 30 seconds. The first version of this claim was unmeasured, because the
hung child had been killed by hand before the watchdog existed. A rerun with
`--scenes app-tasks,app-text` recorded `stopped responding during this scene
(no progress for 60s)` and went on to capture Text, so now it is measured.

Each of these four looked like a bug in the renderer it showed up in, and
each was the harness misreporting.

## What it found

Once the harness was telling the truth, the report was worth reading:

- Skia's single-line `Input` collapses to a two-pixel strip. It loses its
  face and placeholder, and unfocused values aren't drawn. That breaks
  the Run dialog, every prompt, Sync's link field and Groove's numeric fields,
  on both Skia renderers.

  ![The Rename prompt: a proper field under DOM, a collapsed strip under both Skias.](assets/2026-10-14-three-renderers-one-window/input-collapse.png)

- Skia throws on paragraph features it hasn't implemented: emergency word
  breaking (Butler, YoreNet settings, Properties) and preformatted whitespace
  (Installer, Linux). It also throws on unregistered `workbench`/`serif`
  font stacks (Help, Omnia, ScummVM) and on system font resolution (Page).
- Every Wren toy game is blank on native: `Painter: this canvas is not drawn
  here`.

  ![Arkanoid drawn under DOM and browser Skia, and native's Wren error dialog over a blank board.](assets/2026-10-14-three-renderers-one-window/native-painter.png)

- Native host gaps: no `indexedDB` (Chirp), no `caches` (Packages), no
  `requestAnimationFrame` or `window` in some paths (Run, Linux, four
  visuals), and Tasks hangs. These are host work, not rendering.
- The good news: of the 73 windows both Skia renderers drew, 32 were
  pixel-identical between browser and native (under 0.05%). Most of the rest
  differ by host, not by drawing: native has window effects the browser
  lacks, Executor gets fallback icons, and Groove's window isn't clamped to
  the work area.

The fixes follow as their own PRs, each verified by re-running only its
scenes with `--scenes`, against this run as the baseline.

## Lessons

- **A uniform number is a symptom of the harness.** Real renderer drift
  scatters, from 0.07% to 4% to 30%. Twelve windows all near 90% meant
  something upstream of the renderers was the same in all of them. The
  first thing to do with a suspicious number is look at the picture.
- **Determinism has scope.** "Same seed every scene" sounds like more
  determinism, but storage persisted across the scenes the seed was reset
  for. Seed by the identity of the work, not by the clock of the run.
- **Put timeouts outside what can hang.** A timer on the thread that spins
  never fires. Supervision belongs one process up, watching progress.
- **When the same API exists everywhere, build the probe on it.** One
  catalog and one settle loop meant the three captures could only differ
  where the renderers do. Everything renderer-specific is in two
  short drivers.
