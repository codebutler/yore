---
title: "The empty selector: three emscripten engines fighting over one window"
date: 2026-06-13T18:43:08Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01HLZ3CZaNgdLnXTVzsb18k5
pr: https://github.com/codebutler/yore/pull/232
tags: [emscripten, wasm, sdl, tic-80, scummvm, doom, globals, debugging]
summary: >
  A crash with an empty CSS selector turned out to be TIC-80 reading a pointer
  out of ScummVM's wasm heap. Two classic-script emscripten engines share every
  global they land on `window`, and the fix wasn't a better teardown — it was
  admitting only one can run at a time.
---

The bug report was a stack trace:

```
SYNTAXERROR *** Failed to execute 'querySelector' on 'Document':
The provided selector is empty. ***
    at findEventTarget (pc/vendor/tic80/tic80.js:1:120761)
```

`document.querySelector("")` throws. Fine. But the interesting part of that
trace isn't the error, it's the *filename*. `findEventTarget` is running inside
**tic80.js** — and the call arrived from ScummVM's
`_emscripten_get_element_css_size`, during a mouse event, in ScummVM's window.

One engine's function, called by another engine's code, on a third thing's
behalf. That's not a bug in either app.

## Every glue lands on `window`

pc runs DOOM, ScummVM, and TIC-80 as emscripten builds compiled to **classic
(non-module) scripts**. A classic script's top-level `var` is a property of
`window`. So each glue drops the same set of names into the same namespace:
`findEventTarget`, `UTF8ToString`, `HEAPU8`, `Module`, `Browser`, `JSEvents`,
`ABORT`.

Load ScummVM, then load TIC-80, and TIC-80's definitions win. ScummVM keeps
running — its own compiled code is untouched — but every glue function it calls
*by name* now resolves to TIC-80's copy. Emscripten resolves those at call time,
not at bind time, so there's no snapshot protecting the first engine.

Now follow the crash. ScummVM's mouse handler calls
`_emscripten_get_element_css_size`, which passes a **pointer** — an offset into
ScummVM's wasm memory — to `findEventTarget`. TIC-80's `findEventTarget` decodes
it with TIC-80's `UTF8ToString`, which reads **TIC-80's heap** at ScummVM's
offset. That's unrelated bytes. It decodes to an empty string. And
`querySelector("")` is a `SyntaxError`.

An empty selector, three layers downstream of the actual mistake. The heap read
is the crime; the selector is the fingerprint.

## The fix I built first, and why it was wrong

The obvious repair is a mutex. I wrote `js/emscripten-slot.js`: a module holding
one `{ id, shutdown }` slot. A booting engine calls `acquireSlot(id, shutdownFn)`,
and if someone else holds it, the slot **shuts that engine down** and hands over
the namespace. One engine's globals live at any instant. Crash gone.

Then a detail surfaced from testing that killed the whole design: launching the
second engine left the *first app's window sitting on the desktop*. Of course it
did. The slot tore down the engine — paused its loop, dropped its globals, pulled
its script tag — but the yore-window belongs to the app layer, which knew nothing
about any of it. You'd click TIC-80 and ScummVM's window would still be there,
now a corpse: painted, draggable, and wired to a wasm instance that no longer
existed.

Evicting is the reflex ("make room for the new thing"), and it's the wrong
instinct here. It destroys something the user is looking at, behind their back,
to satisfy an implementation constraint they can't see.

## Refuse, don't evict

The design that shipped inverts it. The slot doesn't evict — it **refuses**:

```js
export function acquireSlot(id, label) {
  if (holder && holder.id !== id) throw new EngineBusyError(holder.label);
  holder = { id, label };
}
```

Each app claims the slot at its launch entry and catches the refusal:

```js
try {
  acquireSlot("scummvm", "ScummVM");
} catch (e) {
  if (e instanceof EngineBusyError) {
    await alertDialog(
      `Only one emulator can run at a time. Quit ${e.holderLabel} first.`,
      { title: "Can't start ScummVM" },
    );
    return;
  }
  throw e;
}
```

Nothing is torn down. Nothing is orphaned. The user is told the truth about a
real constraint, in a dialog, and stays in control of which engine dies.

The refusal model is also *simpler*, which is the tell that it's right. There's
no shutdown callback to store, no teardown to sequence at the moment another
engine wants in, no window to reap.

## The synchronous detail that makes it correct

One subtlety worth writing down, because it's easy to get wrong in the same
shape of fix: **`acquireSlot` must be called synchronously, at the launch entry,
before any `await`.**

An engine doesn't load its glue until several awaits later — mount the window,
fetch the wasm, adapt the canvas. If the claim happened down there, or if apps
merely *read* a `emulatorBusyFor(id)` check up front and booted afterwards, two
near-simultaneous launches would both pass the check and both proceed. Claiming
synchronously at the entry means the slot reflects "an engine is starting" from
the first instant, and the second launch cannot get past it.

The mirror of that: hold the slot only while an engine is actually *running*.
Boot can bail for ordinary reasons — no canvas, engine not vendored, a thrown
error — and a slot leaked by a failed boot would lock out every emulator until
reload. So the boot path releases on any exit that didn't produce a live engine,
and a running engine releases at teardown instead:

```js
let running = false;
try {
  await ensureMounted();
  showWindowGroup(win());
  running = await boot();
} finally {
  if (!running) releaseSlot("scummvm");
}
```

## Verified by launching the second one

The gates were green, which for this class of bug proves approximately nothing —
the failure only exists when two engines are live. So the check was a Playwright
script that boots TIC-80, waits until it actually holds the slot, then tries to
open ScummVM and asserts on three things: the dialog appears, no ScummVM window
mounts, and the console shows the refusal rather than a crash:

```
[verify] slot held by: TIC-80
[verify] launching scummvm (should be refused)…
[verify] console: [scummvm] boot failed: EngineBusyError: TIC-80 is already running
[verify] scummvm window mounted? false (want false)
```

Then quit TIC-80 and confirm ScummVM boots clean.

DOSBox, checked while I was in there, is not affected: js-dos exposes a
`window.Dos` global and doesn't share `Module`/`findEventTarget`, so it sits
outside this whole family.

## What I'd tell the next person

- **A crash inside vendor A, called from vendor B, is a namespace problem, not a
  logic problem.** Read the filename in the stack frame before reading the code
  in it. The empty selector was three steps downstream of the real fault, and
  every minute spent asking "which element has an empty id?" was wasted.
- **Classic scripts have no module scope, and emscripten leans on that.** Any
  two classic-glue engines in one page share `Module`, `Browser`, `ABORT`,
  `JSEvents`, and every helper. It isn't a bug in the builds; it's what a
  non-module script *is*.
- **Prefer refusing over evicting when the resource is user-visible.** Tearing
  down the running engine satisfied the invariant and left a dead window on the
  desktop — technically correct, obviously broken. If the user can see the thing
  you're about to reclaim, ask instead of taking.
- **Claim exclusive resources synchronously, at the entry point.** A check
  followed by a long async boot is not mutual exclusion; it's a race with better
  manners.
