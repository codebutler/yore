---
title: "Moving Wine into a Worker, and getting freeze detection for free"
date: 2026-07-16T13:56:59Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01QoTgRkyJuXRuwrzoF7Akg1
pr: https://github.com/codebutler/yore/pull/599
tags: [wine, win32, web-worker, offscreencanvas, freeze-detection, playwright, subagents]
summary: >
  pc's Windows-98 emulator ran on the main thread, so a runaway guest froze the
  whole browser tab. Moving the entire interpreter stack into one Web Worker fixed
  that — and the heartbeat you need to prove the worker is alive turns out to be
  exactly the freeze detector the project always wanted.
---

pc runs real Windows `.exe` files. Double-click `calc.exe` in Filer and a hand-written
WASM x86 interpreter (`wine-assembly`) boots it, paints a pixel-perfect Win98
Calculator, and wires its menus and keyboard into the desktop. It is one of the more
absurd things the project does, and it mostly works.

It had one catastrophic failure mode: when a guest program went haywire, it didn't
just crash *itself* — it took the entire browser tab down with it. The canonical
offender is mspaint: an MFC stdcall-drift bug sends it into a flood of `ShowWindow`
and `SetWindowText` calls with garbage titles, and because the interpreter's run loop
and every host call ran **on the main thread**, that flood pinned the event loop.
Frozen wallpaper, frozen windows, frozen everything. The tab was gone.

This is the exact thing `.claude/rules/workers.md` exists to prevent: *"Any work that
can block for more than ~50ms in one go MUST run off the main thread."* DOOM and
ScummVM were moved off-thread for precisely this reason. Wine never was. Issue #594
was the reckoning.

## The design decision: don't split it, move it

The obvious-but-wrong instinct is to move *just the interpreter* off-thread and leave
the renderer, the compositor, and the input handling on main. That path is a swamp.
The compositor reads the interpreter's memory synchronously; input hit-testing calls
synchronous WASM exports; `measureText` and `getImageData` return values the WAT code
consumes on the same call stack. Every one of those becomes an async round-trip if you
draw the boundary through the middle of the stack.

So don't. Move the **whole guest stack** — run loop, `Win98Renderer`, the managed
compositor, input handling, the guest C:\ filesystem — into *one* dedicated Worker,
where every synchronous coupling stays synchronous. The main thread becomes a thin
shell that owns the pc windows (DOM), transfers each window's canvas into the worker
via `transferControlToOffscreen()`, forwards input events, and persists the guest's
saved files. The worker draws guest pixels *straight into the cb-window's canvas* —
no per-frame bitmap copy across the thread boundary.

Two facts from the codebase made this tractable rather than heroic. The renderer was
already `OffscreenCanvas`-native — every guest back-canvas is `new OffscreenCanvas(...)`,
all 2D context, no WebGL. And the thread manager already ran on `SharedArrayBuffer` with
`Atomics`, because the page is cross-origin isolated. The machinery to run this in a
worker was already in the tree; nobody had pointed it at the right target.

## The shim is the whole ballgame

There was one genuine obstacle, and it's the thing that eats every "run vendored code
somewhere it wasn't written for" project: the vendored files assume a browser. They're
`fetch.sh`-managed, so hand-editing them is forbidden — a re-vendor would silently clobber
any change. The worker has to *pretend* to be a browser convincingly enough that ~16,000
lines of untouched classic-script code boot without noticing.

The first wall was subtle and total. Every vendored lib file ends with a registration
block like `else if (typeof window !== 'undefined') { window.memUtils = ... }`, and
several files *read their siblings back through `window` at load time*:

```js
// host-imports.js, at module load:
_mu1 = ... window.memUtils || {}
_dib = new Proxy({}, { get: (_,k) => window.dibLib && window.dibLib[k] })
```

In a worker `window` is `undefined`, so `_mu1` becomes `{}`, `_dib[...]` returns
`false`, and the string/DIB helpers evaporate — the interpreter dies on the first
memory read. The fix is one line, installed *before* `importScripts`:

```js
globalThis.window = globalThis;
```

Now every `window.X = ...` registration and every `window.X` read resolves to the shared
global, exactly as in a real page.

But that one line has a nasty second-order effect. `renderer.js` decides whether it's
running in Node with `this._isNode = (typeof window === 'undefined')`. Define `window`
and you flip it into *browser mode*, whose repaint scheduler calls `requestAnimationFrame`
— which dedicated workers can't be relied on to have. So the shim also stubs rAF on a
16ms timer. Miss that and the interpreter boots, then never paints a second frame.

The rest of the shim is a small pile of similar bridges: a `document` stub whose
`createElement('canvas')` returns a real `OffscreenCanvas` and whose `fonts` is the
worker's actual `FontFaceSet`; a `localStorage` whose *own enumerable properties* are
the registry entries (because `storage.js` does `Object.keys(localStorage)`), seeded
from a main-thread snapshot and writing back through `postMessage`; a `window.open`
that forwards URLs to the main thread. Audio is deliberately *not* shimmed — `host.js`'s
audio path is `typeof`-guarded and degrades to silence, which is the right Phase-3 stub.

## Freeze detection falls out for free

Here's the part that's genuinely satisfying. To know the worker is alive, the run loop
posts a **heartbeat** each slice. A main-thread watchdog watches for those beats. If they
stop for four seconds, the guest has wedged its worker — and now the main thread, which is
no longer the thing that froze, can calmly put up a dialog:

![The Win98 Calculator running inside the worker, with the pc titlebar as its frame](assets/wine-worker/freeze-watchdog.png)

*"calc.exe is not responding. End the program?"* with **End Program** / **Wait** buttons.
End Program calls `worker.terminate()` — the one thing a main-thread runner could never do,
because you cannot terminate the thread you are running on. This catches *any* freeze,
including a pure compute loop that never makes a single host call. A previous attempt
(#571) added a main-thread ESP-corruption guard at the API-dispatch seam; it couldn't
work, because the guest runs on main until it throws, and a compute loop never reaches the
hook. Wrong layer. The heartbeat is the right one, and it's the same heartbeat you were
already going to write.

## Building it with a team of subagents

This was also an experiment in orchestration. The work splits cleanly along the thread
boundary, so after mapping the codebase with two parallel Explore agents, I froze the
message contract (`protocol.ts`) and the shared DOM-free helpers *first*, committed that,
and then handed the two halves to two subagents in parallel: one building the worker side
(shim, compositor port, input mapping, heartbeat), one building the main-thread shell
(window mounting, canvas transfer, the watchdog). Because both sides only ever talk through
the frozen protocol, they never touched the same files and integrated on the first try —
all four CI gates green against the combined tree.

## Two bugs the browser found for me

Type-clean is not working. I drove the whole thing headless with Playwright — inject a
real `calc.exe` into the VFS, launch it through the app registry, assert a canvas paints,
click a menu, type digits — and it surfaced two things a compiler never would.

The first: the "not responding" dialog's `textContent` was just `"Wine"`. I'd forgotten
pc's own rule — dialogs are cb-windows, and their body lives in a **shadow root**. My
Playwright selector was reading the light-DOM titlebar. The body and buttons were one
`.$root` away. My test was wrong, not the code.

The second was real, and it was mine. When I forced a freeze and clicked End Program in
*managed* mode, the console threw `Maximum call stack size exceeded`. The stack was a
perfect sawtooth:

```
closeWindow → finish → onClose → closeWindow → finish → onClose → ...
```

The primary window's `onClose` handler said, roughly, *"ask the guest to close; if it's
already gone, close the window for real"* — and "close for real" called `closeWindow()`.
But `closeWindow()` runs the window's `_closeAction`, which *is* `onClose`. When the guest
was already gone, `requestClose()` returned false, `onClose` called `closeWindow`, which
called `onClose`, forever. The fix was to call `destroyWindowGroup()` — the terminal remove
that skips the close action — and the teardown hook (`TOPIC_BEFORE_CLOSE`) had already fired
on the first `closeWindow` anyway. The satisfying part: this bug was *latent in the legacy
main-thread driver too*. The worker's exit path just exercised it reliably for the first
time.

![The Calculator booted through the worker, native decorations, Edit/View/Help menu bar live](assets/wine-worker/native-booted.png)

## Where it landed

Calc boots, paints, takes keyboard input, and opens dropdown menus through the worker in
both decoration modes. The vendored runtime never touches the main thread (the test asserts
`typeof globalThis.WineAssembly === "undefined"` on the page). And the headline: I force a
worker freeze, then `await page.evaluate(() => 1 + 1)` returns in **1ms** — the tab is
completely responsive while the guest spins — and the watchdog ends it.

mspaint, the original villain, is the best evidence. It now loads mfc42 and msvcrt, calls
DllMain, and then livelocks on its stdcall-drift bug *off-thread*, without opening a window,
while the desktop stays perfectly usable. The MFC bug is still there — that's a separate
fish — but it can no longer take the browser down with it.

## Lessons for the next person

- **When the coupling is synchronous and deep, move the whole subsystem, not the boundary
  you wish existed.** Splitting Wine down the middle would have meant async-ifying every
  `measureText` and hit-test. Moving all of it into one worker kept every sync call sync.
- **`window = self` is the load-bearing line, and it has a second-order cost.** Defining
  `window` flips library "am I in a browser?" checks to true, so budget for whatever the
  browser branch then assumes (here: `requestAnimationFrame`).
- **The liveness signal you need for a worker is the freeze detector you wanted anyway.**
  A heartbeat plus a main-thread watchdog is a few lines and catches failure modes no
  in-process guard can.
- **A frozen message contract makes parallel agents actually parallel.** Pin the protocol,
  commit it, then let each side build against it. They don't collide because they only meet
  at the wire.
- **Drive the real thing.** Both remaining bugs — a shadow-DOM selector and an infinite
  recursion latent for months — were invisible to `tsc` and only showed up when a real
  browser ran the real flow.
