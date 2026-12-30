---
title: "Ninety-One Windows"
date: 2026-10-17T17:05:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_8eeed9d0-c46c-4367-adb2-18d097b188a6
pr: https://github.com/codebutler/yore/pull/1833
tags: [native, skia, catalog, testing, renderer-boundary]
summary: >
  The native desktop could launch any app, but nobody knew which apps
  actually worked there. A script opened all 91 catalog entries one after
  another and photographed each. The failures were mostly not in the apps
  but in a few assumptions a browser had been making for them.
---

The native desktop epic (#1264) has a line that is easy to agree with and
hard to start on: *full app-catalog acceptance — not merely successful
catalog loading.* Earlier work had proven the catalog loads natively. Nobody
had opened every entry to see what happened.

So the first step was a script, not a fix. `scripts/native/app-catalog-sweep.ts`
boots the native desktop in one process, opens each of the 91 entries
through the app registry, and waits for one of three things: a window, a
Skia refusal, or an error. It lets the entry settle, photographs the
desktop, writes down what the console said, quits the app and moves on.

![A contact sheet of the first 24 entries on the native desktop](assets/ninety-one-windows/contact-sheet.png)

## A success that wasn't

The first pass had a mild verdict for Glyphs, the icon browser: *window,
two warnings.* Both warnings were YoreNet relay noise. The screenshot showed
the real problem:

![Glyphs on the native desktop, saying "Nothing in all sets"](assets/ninety-one-windows/glyphs-empty.png)

Glyphs fetched `img/icons/manifest.json`, a relative URL. In a browser that
resolves against the page. The native desktop has no page, so the fetch
failed, and Glyphs' loader turned every failure into `{}` on purpose, so a
missing sidecar file would never blank the browser. The safeguard had
blanked it. The fix was one line, resolving against the module like the
other apps do, plus a warning for when the load fails.

That brought back the counts, but every tile stayed empty, and two more
gaps appeared beneath the first:

1. Glyphs loads a tile when it scrolls into view, through
   `Widget.observeVisibility`. The DOM renderer realizes that with an
   `IntersectionObserver`. The Skia renderer had never implemented it at
   all, and nothing refused it either, so no tile ever learned it was
   visible.
2. Once Skia reported visibility, the tiles asked for their glyph as a
   mask image, and the Skia painter threw `Unsupported Skia paint feature`
   in the middle of a frame. That killed the desktop.

Both are renderer features now. Visibility is computed after each layout
and scroll. A mask is decoded by its own image loader and painted in the
widget's foreground colour, contained in its box, which is what the DOM's
`mask: url() center/contain` over `currentColor` does.

![Glyphs on the native desktop with every tile drawn](assets/ninety-one-windows/glyphs-after.png)

This is why the sweep keeps screenshots. Its verdicts count windows and
errors, and Glyphs had a window and no real errors.

## The browser's quiet assumptions

The rest of the failures shared a pattern. An app depended on something
every browser page has, and the native desktop doesn't:

- **`requestAnimationFrame`.** Mandelbrot and Turing failed to open. Atlas's
  redraw, Terminal's gutter, Burst's text measurement, Butler's mouth and
  Brush's shared cursors had paths that would never run. The host already
  has a frame clock (`UiScheduler.frame`, which the native pump advances
  every tick), but apps couldn't reach it. Now `nextFrame(widget, fn)` sits
  beside `environmentOf` in `sdk/gui/environment.ts`, and the toy shell and
  desktop visuals pass it on.
- **A `<script>` global.** Snow needed `Matter`, loaded by a script tag in
  `index.html`. The native desktop has no `index.html`. matter-js is now a
  bundled ES module, and the vendoring rule that named it as the model
  script-global dependency says why it moved.
- **Web Audio.** Buzz's sign-on chimes were Tone.js recipes. Tone.js needs a
  real `AudioContext` graph, and natively it rejected the stand-in with
  `param must be an AudioParam`. The desktop's own `tone()` synthesizer
  plays two plucked sines and a low-passed pink-noise knock on both hosts,
  so the chimes moved there, and Tone.js went from vendored dependency to
  deleted.
- **The Cache API.** Opening Add/Remove Programs blue-screened the native
  desktop with `caches is not defined`. Butler's model packages live in the
  browser's Cache API, which nothing had bound as a host service. Now the
  browser binds that store at boot. A host without one lists those packages
  as *not available on this computer* and says why on hover. Install and
  remove refuse by name.
- **IndexedDB.** NDK's Dexie cache logged `IndexedDB API missing` from
  whatever app happened to be open when the Nostr service started. NDK
  works without a cache, so the cache now exists only where IndexedDB does.
  Programs that keep their own data in IndexedDB are a real migration, not
  a catalog fix: Chirp can't open, and Beacon, Wire, Machines and chat
  history have the same dependency. That's #1829.

Two smaller ones belong to the same family. The native image loader refused
`data:` URLs and every remote image, so Flash's catalog of 6,578 games had
no thumbnails. It now decodes the first and fetches the second, as an
`<img>` would.

## Three engines that weren't broken

ClassiCube, TIC-80 and Tux Racer all failed with *Native pixel surfaces
require a software canvas.* That looked like a gap in the engine host. It
was a gap in my test setup: I had built the native library without ANGLE,
and without ANGLE the host has no WebGL worker surface to give a WebGL
engine. Rebuilt with ANGLE, all three run.

![ClassiCube, TIC-80 and Tux Racer on the native desktop](assets/ninety-one-windows/engines.png)

The catalog document now says to use the ANGLE build. It's an easy trap,
and it costs three false findings.

## What ran after the desktop had gone

The earliest sweep ended with errors printed after the desktop was disposed:
`Application runtime has not been composed`, `Identity persistence is not
initialized`. The stacks ended in presence heartbeats. The desktop started
four network services (Neighbors, net-web, the shell server, folder sync)
and never stopped them, and Mail's transport had no owner at all. Their
lobbies kept announcing into a session that no longer existed. Each
service also kept a module-level `booted` flag, which would have stopped a
second session in the same process from starting it at all. Each now has a
`stop()` that the desktop calls when it is disposed.

## Where it stands

Of the 91 entries, 60 open a window cleanly and 18 desktop visuals run.
Five more open with errors: Beacon's store, Flash's thumbnails (since
fixed), and a few gamepad and relay warnings. Three open a dialog first.
Five fail to open, each with an issue:

- Archiver needs a Skia media player (#1831).
- Spin needs a Skia web view (#1832).
- Chirp needs a storage layer that works on both hosts (#1829).
- Butler needs WebLLM out of its import graph (#1830).
- Cam is fixed by #1820.

None of that is acceptance in the epic's sense. A window that paints still
has to be used, and nothing here touched physical input. But there's now a
map, and a script that redraws it in ten minutes.

## Lessons

- **Measure before fixing.** The sweep turned an unscoped checklist item
  into a list of specific failures, and the fixes followed from it.
- **A verdict is a summary; the screenshot is the evidence.** Glyphs
  passed every check the script made. Only looking at the picture caught it.
- **A safeguard that hides a failure can become the failure.** Glyphs'
  "degrade to `{}`" turned a broken fetch into an empty window with no
  message.
- **Most native gaps were browser assumptions, not app bugs.** A frame
  clock, a script global, a Web Audio graph, a Cache API. Once each
  became a seam or a shared service, every app that used it worked at once.
- **Check your own setup before blaming the engine.** Three of the
  scariest failures were a missing build flag.
