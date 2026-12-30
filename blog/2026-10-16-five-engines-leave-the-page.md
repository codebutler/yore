---
title: "Five Engines Leave the Page"
date: 2026-10-16T01:03:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_6e9e8447-90fc-400e-b8d8-b8da5debcddb
pr: https://github.com/codebutler/yore/pull/1791
tags: [skia, renderer, engines, workers, webgl, wasm, native]
summary: >
  DOOM, ClassiCube, Tux Racer, Retro, Flash and Linux's Wayland compositor were written for a web page:
  a <canvas> in the DOM, document listeners, an AudioContext, IndexedDB. The
  Skia renderer has none of that, and the native desktop has no page at all.
  This session moved them into workers that receive a transferred canvas
  and a small, honest imitation of the page each one actually touches. It
  also found a C bool/int ABI crash, a missing property that silenced Howler,
  fonts freed out from under a canvas, and a 160×120 picture stretched over a
  window.
---

Yore has three renderers now: the DOM, Skia in the browser (one CanvasKit
canvas for the whole desktop), and Skia on the native Mac desktop. Ordinary
widgets work on all three. The "legacy engines" didn't. They are vendored
programs written for a web page, and each one reached for that page in its
own way. On the Skia renderers they were refused at admission, by name:

```
SkiaCapabilityAdmissionError: Skia rejected inserted-subtree widget 487
(engine-surface): realize-widget requires engine-surface; owner native-runtime:engine
```

The session started with a plan (`docs/legacy-engine-skia-plan.md`) and one
rule in it that mattered more than the rest. Don't port each engine to Skia,
and then again to native. Give every engine the same thing to stand on:
**a worker, a transferred Canvas, and a stand-in for exactly the slice of the
page that engine uses.** The DOM renderer becomes one more consumer of that
path rather than a special case.

By the end, five engines run on all three configurations. Most of the time
went into the gaps between "the window painted" and "it works".

## The shape every engine ended up with

Every port came out the same:

- **A session in `sdk/lib/`** (`doom.ts`, `classicube.ts`, `tuxracer.ts`,
  `retro.ts`, `flash.ts`). It owns the worker, the canvas transfer, the
  desktop files the engine persists to, and the sound.
- **A worker host in `sdk/platform/vendors/`.** It builds the fake `window`
  and `document` the vendored code expects, and nothing more.
- **`EngineSurface` composes a `Canvas`** for any engine identity the shell
  registers (`provideEngineSession`), so the engine needs no renderer
  capability. For Tux Racer it also takes a `stage.layer()`, a second,
  transparent canvas laid over the game.

On the main thread, each session is about two hundred lines of plumbing. The
interesting parts were all in the stand-ins.

## DOOM: a crash that was there all along

DOOM went first and immediately crashed on *every* renderer, including
`main`. A new game read a garbage `mo->subsector` in `P_PlayerThink`. The
cause predates this work. Emscripten 3.1.69's `<emscripten.h>` includes
`<stdbool.h>`, so upstream's `doomtype.h` gave two translation units
(`g_game.c`, `d_main.c`) a one-byte `boolean` and the rest of the engine a
four-byte one. Structs laid out by one half were read by the other. The fix
was one line in the vendored patch (always `int` in C) and a rebuild with
the matching emsdk. Finding it took a probe build: the debug build changed
the behaviour (`ASSERTIONS` moved things around), so the useful evidence came
from Node with V8 and wasm function names.

## ClassiCube: IndexedDB, but backed by files

ClassiCube keeps its worlds in IDBFS, Emscripten's IndexedDB-backed
filesystem. A worker on the native desktop has no IndexedDB, and on the
desktop saves belong in the user's files anyway. So the worker gets a
**snapshot IndexedDB**. It implements exactly the subset IDBFS calls (one
store, a timestamp index, a key cursor, get/put/delete), it is seeded from
`/Home/Library/ClassiCube`, and every write comes back to the session as a
file. Anything outside that subset throws rather than silently losing data.
Worlds kept in the old page's IndexedDB are imported once.

Review caught two security problems in the first cut, both about links the
game can ask the desktop to open. A chat message on a server picks that URL,
so it must never reach the desktop's own app schemes. The fix allows web
links only, and refuses a web link that wraps an internal URL.

## Tux Racer: a HUD with nowhere to live

Tux Racer is an ES module that renders WebGL2 into `#game-canvas` and draws
its HUD into seven DOM nodes: spans whose `innerText` it sets, a 2D speed
gauge and a touch-stick canvas. In the worker those spans are plain objects.
The worker composites them, with the gauge and the icons, into the second
canvas whenever the text changes. Redrawing only on change mattered: a
full-window transparent layer uploaded every frame made browser Skia under
SwiftShader slow enough that every CDP command took a minute.

![Tux Racer on the native Skia desktop: the slope, Tux, the clock top left, the herring count top right and the green speed gauge bottom right, all drawn by the worker](assets/2026-10-16-five-engines-leave-the-page/tux-racer-native.jpg)

**Silent sound, one missing property.** Howler has no AudioContext in a
worker, so it takes its HTML5 path. My worker `Audio` elements loaded,
reported a duration and fired `canplaythrough`, and nothing ever played. The
cause is Howler's feature check:

```js
if (typeof test.oncanplaythrough === 'undefined') self._canPlayEvent = 'canplay';
```

My class had no `oncanplaythrough` property, so Howler waited for `canplay`,
which I never sent, and every sound stayed queued. Declaring the property
fixed it. A shim has to match the *shape* the guest probes, not just the
behaviour it uses.

**Native needed WebGL2.** The ANGLE bridge only made ES 2.0 contexts. It
gained an ES 3.0 flag, and the JavaScript side gained a deliberately small
WebGL2 subset: what WebGL 1 has, plus core vertex-array objects and
GLSL ES 3.00. The context version is chosen when the canvas is transferred,
so `getContext("webgl2")` answers only on a surface opened as `webgl2`.

**Fonts freed out from under a canvas.** On native there is no
`OffscreenCanvas`, so the 2D work runs on CanvasKit's own Canvas2D
emulation. The first native HUD frame threw:

```
BindingError: Cannot pass deleted object as a pointer of type sk_sp<Typeface>
```

The emulation keeps fonts in one table shared by every canvas, but each
canvas frees the faces *it* loaded when disposed. My shim reloaded the fonts
on every resize and disposed the old canvas, freeing faces the table still
pointed at. Now the fonts load once, on a canvas that never dies. The same
emulation also ignores `textAlign` and `textBaseline` and has no
`createConicGradient`. The shim supplies all three: the herring count is
right-aligned, and the gauge sweeps green, not black.

![Tux Racer maximised on the DOM renderer, HUD in the corners](assets/2026-10-16-five-engines-leave-the-page/tux-racer-maximized-dom.jpg)

## Retro: EmulatorJS without EmulatorJS

Retro hosted EmulatorJS's whole page in a WebView. Its libretro cores are
RetroArch Emscripten builds packed in 7z archives. The new session unpacks a
core with EmulatorJS's *own* extractor, run in a worker the session spawns,
and does what EmulatorJS's `GameManager` did, directly on the core's exports:
write `retroarch.cfg`, mount the save folder, write the ROM, then
`callMain`. The keyboard becomes `simulate_input` calls on player one's
RetroPad, so the core never sees a DOM key event and RetroArch's own hotkeys
stay off.

Sound was the interesting part. The cores use Emscripten's OpenAL, which
schedules decoded `AudioBuffer`s on buffer sources against
`ctx.currentTime`. A worker has no AudioContext, and the native page has no
Web Audio either. So `scheduled-audio-context.ts` is an AudioContext that
does no audio at all. Every started source's samples go to the page as plain
PCM, scaled by the gains it passes through, and the clock runs in real time
so OpenAL's queue accounting stays honest. Ruffle turned out to want the
same thing later.

Three detours:

- **A game that would not start twice.** Reopening Anguna with a battery
  save hung at "Loading". The worker reported `[object Object]`, because
  Emscripten throws an `ErrnoError` that is not an `Error`. Reporting the
  thrown value's own message gave ENOENT: IDBFS restores only the folders its
  records name, and RetroArch keeps saves one folder down (`mGBA/`). With a
  folder record added, it hung silently instead. IDBFS reports a sync
  finished only from the transaction's `oncomplete`, and the snapshot
  IndexedDB never fired it. A sync with nothing to do never needed it, which
  is why first launches always worked.
- **A false alarm.** In Driar (NES) the arrow keys didn't move the player.
  Before touching input I ran the same keys against `main`'s EmulatorJS.
  The player didn't move there either; that spot of the level just doesn't
  allow it. Anguna (GBA) proved the input path.
- **Bundled games were unreadable on native.** The VFS fetched a static file
  record by its site-relative path (`roms/anguna.gba`), which a page resolves
  against its document. Bun has no document, so the fetch threw. Records now
  resolve against the site root derived from the module's own URL, which
  serves the browser and native alike.
- **Battery saves landed one folder deeper** (`/data/saves/Gambatte/…`) than
  my path mapping allowed. A ten-second instrumented run listed the save
  directory and showed it.

![Anguna on the native desktop: the dungeon with the hero, slimes and skeletons, after walking down from the door](assets/2026-10-16-five-engines-leave-the-page/retro-anguna-native.png)

## Flash: a webpack chunk and a few `instanceof` lies

Ruffle ships as `ruffle.js`, a custom element that loads a webpack chunk and
the wasm. The session skips the element entirely. A twenty-line webpack
runtime (`d`, `r`, `g`, `b` were all the chunk used) gets the
`RuffleInstanceBuilder`, and `build(container, player)` gets a container that
is a stand-in, with the transferred canvas as the `<canvas>` Ruffle thinks it
created. wasm-bindgen checks types with `instanceof HTMLCanvasElement`, so the
worker defines those globals as objects with `Symbol.hasInstance` that
recognise the stand-ins.

Two of the bugs here were mine:

- **My test movie was wrong.** With no SWF on disk, I hand-wrote one: a red
  square crossing the stage over 40 frames. Ruffle reported
  `Invalid fill style`. Forwarding the worker's console showed it was my
  shape record. I had written one flag bit too many, and every later field
  was read off by one.
- **My test harness blue-screened the desktop.** A shell loop that didn't
  word-split in zsh sent a CDP key event with no key code. The desktop's
  input router refused it with a BSOD. The desktop shouldn't fall over on a
  malformed event, but the trigger was my script.

**Keys went nowhere.** Clicks worked and keys didn't, until a trace of every
`addEventListener` call showed Ruffle listening for `focusin` on its
container. Window keys are ignored unless that container has focus. On a
page, a press on the canvas focuses it and the focus bubbles; the stand-ins
don't bubble. Sending `focusin` to the container on a press fixed it.

![Bloxorz from the Flash catalog on the DOM renderer, level 1 with Moves: 1 after an arrow key tipped the block](assets/2026-10-16-five-engines-leave-the-page/flash-bloxorz-dom.png)

**The blur was a number.** On native the movie looked soft. My first guess
was compositor resampling. A log line said otherwise:
`canvas 320x240 for 160x120 css`. The player is hidden until its movie
reports, so measuring it when a movie loads read 0×0. The session clamped
that to its minimum, and native never sent a resize as the player appeared.
The screens now fill their parent at 100% and let their own resize reports
carry the size: `canvas 1276x884 for 638x442 css`.

## Linux: the compositor was the page

Linux's GUI apps are real Wayland clients in the guest, composited by
Greenfield, a Wayland compositor written for a browser. Our fork runs it in a
"DOM windows" mode: every guest toplevel gets a desktop window of its own, and
Greenfield's own scene renders to a hidden 1×1 canvas nobody sees. That made
three separate jobs (PR #1792, stacked on this one).

**Windows that were really DOM handles.** The compositor drove its windows
through the DOM renderer's `WindowHandle`, which is `null` under Skia, so the
first Skia run refused with `Wayland window has no native host peer`. It now
talks to a `WaylandWindow` value contract (title, frame, activation, settled
geometry, client decorations, content size limits), and popups are toolkit
`Surface`s with a `Canvas`. The first working Skia window then grew 52 pixels
on every click. A size trace showed the loop: on Skia, a *programmatic*
`setGeometry` was reported as a settled user resize, so the shell told the guest
to fill its whole buffer, shadow margins included. The guest grew by its
shadows and re-committed. The DOM never did this; `onGeometryChange` is documented as
"the user finished moving or resizing". Skia now matches it.

**A disk with no IndexedDB.** On native, the kernel booted to
`mounting /nix directly` and stopped: `indexedDB is not defined`. The disk
journal became a host binding (IndexedDB in the browser, files under the
profile on native), and the shell answered `uname`.

**Greenfield in a worker.** The last piece was making Greenfield itself leave
the page. Its inventory was small: 2D canvases for cursors and server-side
decorations, `createImageBitmap` for guest buffers (xrgb ones arrive as BMP
blobs), `requestAnimationFrame`, a `ResizeObserver` on the driver canvas, and
WebGL on that canvas. The guest transport was already in memory
(`display.createClient`, `connection.message`, `onFlush`), and its shm fds are
views over the kernel's shared memory, so a second worker reads guest buffers
in place. The driver scene got a GL that accepts every call and draws nothing.
That is not a shortcut: the scene is never shown, and giving it a GPU context
uploaded every guest frame to a texture for nobody.

Two bugs came from stand-ins that answered wrong:

- **Menus opened at a negative size.** GTK logged
  `Negative content width -11` and the View menu never appeared.
  Greenfield's popup placement keeps a popup inside
  `document.documentElement.clientWidth`. My stand-in body measured as the
  desktop, but the root element measured 0, so every popup was "constrained"
  to nothing.
- **Native clicks went nowhere.** The worker trace showed button events with no
  motion before them: my native driver synthesizes a press without a move,
  and Greenfield had never been told where the pointer was. A real mouse always
  moves first; a touch or pen tap doesn't. A press now sends its position
  before the button, which is what the popup path already did.

One false alarm cost a profile. `agent-browser press 5` sends 53 as the
native key code, and on macOS 53 is Escape, so Chrome auto-repeated Escape a
thousand times a second into the guest. The trace showed it within one run.
The relaunch it forced wiped the browser profile and the 350 MB Linux install
with it.

![galculator in Scientific Mode on the native desktop, showing 27 after clicking 7 + 2 = and typing *3 Enter](assets/2026-10-16-five-engines-leave-the-page/galculator-native.jpg)

**Cursors and the clipboard.** Two Linux gaps were left after the move.
Greenfield shows a guest's cursor by drawing it into a canvas and setting
`document.body.style.cursor` to that canvas's `toDataURL()`. In the worker,
the stand-in canvas now hands out a token as its "data URL", and the stand-in
body's style reads the token back as pixels plus a hotspot. That value crosses
to the shell, which puts it on the surface's canvas as a toolkit
`cursorImage`. The native desktop had never shown any cursor but the arrow,
so it now realizes the toolkit's cursor value through SDL: named cursors as
system cursors, pictures as colour cursors. Browser Skia read the cursor only
on pointer events, but a guest changes its cursor *after* the motion that
caused it, so the I-beam showed up one move late. It now re-reads after
every presented frame.

The clipboard had never worked, which I first misreported as a regression.
Greenfield moves a selection through pipes: to read a guest's copy it calls
`mkfifo()`, hands the write end to the guest in `wl_data_source.send` and
reads the other end. Our guest bridge threw `mkfifo unsupported`. The guest
kernel's virtio_wl driver already handled pipes; only the JavaScript device
model (in nix-wasm) didn't. It now carries them both ways. A guest pipe passed
in `wl_data_offer.receive` crosses as `{ pipe }`, and the host writes the
paste into it and hangs it up. A host pipe handed to the guest gets a vfd id
with a bit of its own (`HOST | PIPE | n`), so the guest's writes come back as
pipe data instead of being parsed as Wayland messages.

Review caught two problems in that first version. A guest pipe's id is the
guest's own and is reused once the pipe closes, so a paste written late could
land in whatever vfd took the id next, including a Wayland connection. The
host now writes only into pipes it has seen open, and it drops anything still
queued when one closes. Second, Greenfield reads the clipboard at start-up and
accepts a selection from any client, focused or not. So the desktop answers
only while a Linux window is the active window.

![gnome-calculator on the DOM desktop with 7*6 pasted from the desktop clipboard into its entry](assets/2026-10-16-five-engines-leave-the-page/linux-paste-dom.jpg)

## Gecko: software first, then the GPU where it fits

Gecko (Surf's browser engine) was the last engine on a page. Its package is an
Emscripten pthread build with 20 threads whose WebRender uses a broad slice
of WebGL 2. The plan's bounded first step was to boot the glue in a Bun
worker with the GPU off. That worked in about a second, so software mode
(RenderDocument plus a blit into the transferred canvas) became the session's
renderer everywhere, and the page-hosted adapter was deleted.

Software was slower. A heavy test page (240 gradient-and-shadow paragraphs
and a 480-cell table, scrolled 20 wheel steps a second) changed about 12
frames a second, where the old GPU path managed about 33. So the GPU came back
wherever the canvas can carry it.

- **DOM.** The worker gets an OffscreenCanvas linked to a placeholder.
  Emscripten's `pthread_create` transfers it again to the render thread, which
  draws with WebGL 2 and presents implicitly. The worker-side stand-in had to
  look enough like an `HTMLCanvasElement` for that transfer
  (`transferControlToOffscreen`, a parent to wrap it in, a second canvas for
  the `<select>` popup overlay). The first GPU run put every click at (0, 0),
  because the transferred surface reports width 0 and input was scaled by it.
- **Browser Skia.** Nothing shows a placeholder there; frames must be handed
  over. The render pthread now exports its own: its WebGL context is created
  with `preserveDrawingBuffer`, and on each present
  (`geckoOnPresent`, which the wrapper already posts) it snapshots the canvas
  with `createImageBitmap` and sends it over a per-pthread port, one in
  flight. Measured on the heavy page (headless, SwiftShader): **18.5 changed
  frames a second on the GPU against 12.1 in software.**
- **Native.** The native WebGL binding covered only the WebGL 2 subset Tux
  Racer needs. The glue references 527 GL imports, and implementing them
  blind would have taken days. Instead, a flag-gated proxy around the
  native context logged each call the binding lacked (stubbing it so the
  run went on) and each call that raised a GL error. The real demand was
  small: `texStorage2D`, instancing, integer attributes,
  `invalidateFramebuffer`, then `blitFramebuffer` once a page used a blur.
  Most of the work was relaxing WebGL 1 validation: read and draw
  framebuffers, `RED` bytes for the glyph cache, and row-length uploads.
  Two bugs were mine: Emscripten swaps its message handler after load, so
  the run message carrying the canvas bypassed my wrapper; and my new
  bytes-per-pixel table knew `BYTE` but not `UNSIGNED_BYTE`. Scrolling a
  gradient page, the GPU path presents **41–45 frames a second**. Software
  showed 20 a second, but only for the two seconds it took to reach the
  bottom: without async pan/zoom it scrolls in bigger steps, so the two
  numbers are not a like-for-like comparison. An effects page matches the
  software render.

![An effects test page in Surf on the native desktop, drawn by WebRender on the GPU: a blurred heading, a rotated gradient box, a canvas, a blend-mode strip and an SVG circle](assets/2026-10-16-five-engines-leave-the-page/gecko-native-gpu.jpg)

## What is still open

- **Native Gecko on the GPU** covers what WebRender has called so far. 3D
  textures, uniform blocks, fences and queries are still absent there and
  would fail by name if a page reached them.
- DOOM netplay over the worker socket bridge isn't re-verified.
- The Linux clipboard carries text only (no images or other MIME types).
- The guest pipe work lives on codebutler/nix-wasm#249. pc vendors it from
  that branch until it merges.

## Lessons

- **Imitate the page at the narrowest seam, and find the seam by asking the
  engine.** Logging every `addEventListener` call, every IDBFS call, every
  export the core actually exposes beats reading 400 wasm-bindgen imports
  and guessing.
- **Shims are judged by shape.** Howler checked for a *property*;
  wasm-bindgen checked `instanceof`. Behaviour that's right on an object
  shaped wrong is never reached.
- **Before fixing what "doesn't work", run the same input on the reference
  build.** Driar would have cost an hour of input debugging for a level that
  simply doesn't move there.
- **Turn "looks soft" into a number before theorising.** One log line
  (`320x240 for 160x120`) settled what looked like a compositor problem.
- **Generated test inputs are code too.** A hand-written SWF, a shell loop
  and a key press with the wrong native code each produced an error that looked
  like a bug in the product.
- **"It never worked" and "it regressed" need different evidence.** The
  clipboard looked like something the worker move broke. One look at
  `mkfifo` showed it had thrown since the bridge was written.
- **Size the API you must implement by tracing what is called.** The glue
  references 527 GL imports. WebRender called about a dozen of them that
  were missing.
- **An id the other side allocates is not yours to keep.** Anything you hold
  across an asynchronous boundary (a vfd, a pipe, a handle) has to be
  invalidated by the owner's close, not by your own sense of being done.
- **A stand-in that answers wrong is worse than one that is missing.** A
  missing global fails at boot with its name. A root element that measures 0
  produces negative menus three layers away.
