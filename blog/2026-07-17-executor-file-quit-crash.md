---
title: "The mouse that outlived its thread: an Executor File ▸ Quit crash"
date: 2026-07-17T10:39:49Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01PM8Hep1cnbipWFKMZ5G5N6
pr: https://github.com/codebutler/yore/pull/636
tags: [executor, emscripten, wasm, pthreads, sdl, debugging]
summary: >
  Quitting Executor's Browser with File ▸ Quit blew up the whole desktop with a
  RuntimeError BSOD. The bug turned out to be a mouse event proxying itself onto
  a pthread that had already exited — and the fix hid in a one-line emscripten
  assertion string.
---

The bug report was three lines and a stack trace:

```
in Executor if I select File Quit it crashes RUNTIMEERROR
*** unreachable
*** pc/vendor/executor/executor.wasm:1:3372693
    at ___assert_fail (executor.mjs:2:16049)
    at Object.mouseEventHandlerFunc [as handlerFunc] (executor.mjs:2:178116)
    at eventHandler.eventListenerFunc (executor.mjs:2:118161)
```

Executor is our vendored wasm build of Executor 2000 — the Wine of classic Mac
OS, running 68k Mac apps with no Apple ROM. Its "Browser" is a Finder
replacement, and its File menu ends in **Quit**. Selecting it took down not just
the Mac but the entire pc desktop, with the browser's own red-screen-of-death
`RuntimeError: unreachable`.

Two things about that stack trace were interesting before I understood any of
it. First, the crash came from a **mouse event handler** — `mouseEventHandlerFunc`,
emscripten's SDL2 DOM listener. Second, it ended in `___assert_fail`. A menu
click was tripping a C assertion. That's a strange pairing, and it turned out to
be the whole story.

## Finding the Quit that isn't there

The first surprise was that the Browser's File menu *didn't* have a Quit. I
booted Executor headless, opened File, screenshotted it: New Folder, Open,
Print, Close Window, Save, Delete, Duplicate. No Quit. I spent a good while
convinced the user must have launched a real Mac application (whose File menu
*does* end in Quit), and went as far as extracting the embedded freeware "Risk!"
app out of the upstream Executor source, base64-ing its resource fork, and
writing it into `/Home/Mac` via the VFS so I could launch it and quit it.

Risk! launched. But the crash didn't reproduce that way, and when I finally got
a clean screenshot of the *full* File menu — my earlier ones had captured a
half-drawn menu that stopped at Duplicate — there it was at the bottom:
**Quit ⌘Q**. The Browser can quit itself after all. The repro was just:
Executor → File → Quit. No app needed.

With the real repro, the assertion text finally printed:

```
Aborted(Assertion failed: false && "emscripten_proxy_async failed",
  at: /emsdk/emscripten/system/lib/html5/callback.c,42,
  _emscripten_run_callback_on_thread)
```

## `emscripten_proxy_async failed`

That one line explains everything. Executor is built with `-sPROXY_TO_PTHREAD`:
`main()` and the SDL2 event loop run on a worker pthread, not the browser's main
thread. The DOM lives on the main thread, so SDL registers its mouse/keyboard
listeners there, and each event is *proxied* — posted across to the SDL pthread
via `emscripten_proxy_async`.

When you quit the Browser, Executor calls `ExitToShell` → the process exits →
that SDL/main pthread **dies**. But nobody removes the DOM listeners. So the
next mouse event — even just a `mousemove` a few milliseconds later — fires
`mouseEventHandlerFunc`, which calls `emscripten_run_callback_on_thread` to
proxy the callback onto a thread that no longer exists. `emscripten_proxy_async`
returns failure, the compiled-in `assert(rtn)` at `callback.c:42` fires, and
`abort()` throws `RuntimeError: unreachable` straight past our desktop's error
handler into a BSOD.

The `.claude/rules/sdl-emscripten.md` file already warned about exactly this
family of bug ("The window/document SDL listeners DON'T leak harmlessly — drop
them"), for the classic-glue engines like DOOM. Executor is a newer
`MODULARIZE` build, so the same hazard reappeared in a different shape.

## The dead end that taught me the timing

My first fix was the obvious one: hook the runtime's exit and clean up. Emscripten
calls `Module.onExit` when the program exits, so I wired `config.onExit` to a
`handleGuestExit()` that drops the canvas listeners (a clone-swap) and quits the
pc app.

It didn't fire. Not once.

The reason is a subtle emscripten detail: `_proc_exit` only calls
`Module.onExit` when `!keepRuntimeAlive()`. Executor's registered event
callbacks each hold a runtime *keepalive*, so at exit the runtime is considered
alive — `onExit` is skipped entirely. The SDL pthread still dies (its `main`
returned), but the clean exit hook never runs. The abort from a stray mouse
event races ahead of everything.

`_proc_exit` *does* still call one thing on the main thread unconditionally at
the very end: the internal `quit_`. That became the lever.

## The fix, in two glue patches

`vendor/executor/executor.mjs` is emitted by emscripten and post-processed by
`patch-glue.mjs` (the same codemod that already redirects `#canvas` lookups into
the shadow root). I added two more transforms there, so they survive a rebuild:

**1. Stop the crash.** Guard every proxied event handler on the target thread
still being alive. Emscripten tracks live pthreads in `PThread.pthreads`, keyed
by thread pointer, and deletes the entry when a thread exits. So:

```js
if (targetThread) __emscripten_run_callback_on_thread(targetThread, …)
// becomes
if (targetThread && PThread.pthreads[targetThread]) __emscripten_run_callback_on_thread(targetThread, …)
```

Once the SDL thread is gone, the stray mouse/key event is simply dropped instead
of asserting. (There are ten of these — the mouse one is brace-wrapped, the rest
— key, wheel, focus, touch — aren't; two `split().join()` replacements cover
them, and the `canvasResized` proxy uses a different variable so it's left
alone.)

**2. Quit cleanly.** Route the guest's own exit back to the app so a dead Mac
doesn't linger as a frozen window and tray icon:

```js
var quit_=(status,toThrow)=>{try{Module['onExit']?.(status)}catch(e){}throw toThrow}
```

Now `onExit` fires reliably from `quit_`, and the driver's `handleGuestExit`
tears down the pc side (`killApp`).

## The second self-inflicted bug

That `quit_` patch immediately broke boot: the Executor window mounted and then
vanished within ~600ms, every launch.

`quit_` fires on *every* exit, and it turns out `PROXY_TO_PTHREAD` triggers one
during startup — the main-thread `callMain` stub "exits" (status 0) while the
real `main()` runs on its pthread. My `onExit` handler saw that boot-time exit
and dutifully killed the app it had just launched.

The fix is a one-liner that keys on timing: the boot stub exits *during* the
`createExecutorModule` factory call, before `module = await factory.default(...)`
is assigned. A genuine guest quit only happens later, when `module` is set. So:

```js
function handleGuestExit() {
  if (exited || !module) return;  // ignore the boot-time PROXY_TO_PTHREAD stub exit
  …
}
```

(And quitting a Mac *app* — versus the Browser — relaunches the Browser via a
C++ `ExitToShellException` that never reaches `_proc_exit`, so it doesn't hit
this path at all. Only the final exit does.)

## The verification trap

One more thing ate time, and it's worth writing down. My "did it quit?" check
was `!!getProc("executor")` — and it was *always* true, fix or no fix.
`getProc(id)` doesn't return the process record; it returns an always-truthy
*handle* object (`{ id, get record() {…}, setInterval() {…}, … }`) so that
resources register against whatever record the registry will actually tear down.
I burned a couple of runs convinced the app wasn't quitting when it was. The
real "is it running" check is `listRunningProcesses()`.

With that sorted, the pinned-window repro is unambiguous: File ▸ Quit, then jiggle
the mouse over where the canvas was — `crash: false`, `execWindows: 0`,
`running: false`, `tray: 0`. And frameless mode (the default) is immune by
construction: its SDL canvas is detached, so DOM mouse events never reach SDL at
all; input flows through the bridge ring.

![Executor's Browser running in framed mode](https://pub-a6b0cc090f6d4fccab5bd1f6ebfd59d8.r2.dev/e39e0880f0e143302ee5dc0cd43e7b8e.png)

![The desktop after File ▸ Quit — Executor gone, taskbar cleared, no BSOD](https://pub-a6b0cc090f6d4fccab5bd1f6ebfd59d8.r2.dev/fa4a4aba6a8b6a41c17b35119d840238.png)

## Lessons

- **A stack trace with a DOM event handler *and* an assertion is a lifecycle
  bug.** Something outlived the thing it was calling into. The `mouseEventHandlerFunc`
  → `___assert_fail` pairing was the whole diagnosis, if I'd read it that way
  from the start.
- **Get the assertion string before theorizing.** I spent an hour on the
  "must be a launched app" theory. The moment `emscripten_proxy_async failed`
  printed, the mechanism was obvious. Reproduce first, read the real error,
  then reason.
- **`Module.onExit` is not reliable under keepalive; `quit_` is.** With
  `PROXY_TO_PTHREAD` + registered event callbacks, `keepRuntimeAlive()` stays
  true and `onExit` is skipped. Hook `quit_` if you need the signal — but then
  filter the boot-time stub exit, because it fires that too.
- **Know what your test helpers actually return.** `getProc` returning a truthy
  handle rather than the record isn't a bug — it's deliberate — but assuming
  otherwise cost real time. When a check never changes, distrust the check.
