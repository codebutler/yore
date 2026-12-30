---
title: "Five ways the main thread lied: putting DOSBox in a worker"
date: 2026-07-18T20:54:12Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01NEuxSCXGHrwKebdXr2ACbU
pr: https://github.com/codebutler/yore/pull/696
tags: [dosbox, wasm, workers, sync-vfs, emscripten, sdl, asyncify, atomics]
summary: >
  DOSBox was the last of four emulators still running on the browser main thread,
  where its filesystem couldn't block on Atomics.wait and so couldn't ride the
  sync-VFS servicer. Moving it into a worker should have been a copy of the
  ScummVM port. Instead the js-dos loader, SDL1, and ASYNCIFY each had a
  main-thread assumption baked in that only surfaced as a fresh crash on the next
  boot. This is the story of the five of them, and the one debugging habit that
  cracked each.
---

# Five ways the main thread lied: putting DOSBox in a worker

pc runs four emulators — TIC-80, ScummVM, Wine, and DOSBox. The first three had
already moved onto the **sync-VFS substrate**: the emulator runs in a Worker, and
when its guest touches the filesystem, a `SyncVfsClient` blocks the worker on
`Atomics.wait` while the main thread services the request against pc's async VFS
over a `SharedArrayBuffer`. The payoff is a *live* drive — the guest reads and
writes pc's real files, no bulk copy, no debounced two-way mirror.

DOSBox was the holdout. It still ran on the main thread, where `Atomics.wait` is
illegal, so it was stuck on the old `createVfsMirror`. The plan was almost
insultingly simple: do what ScummVM did. Transfer an `OffscreenCanvas` to a
worker, stub the DOM APIs SDL expects, forward input as messages, ship audio back
out, mount the VFS filesystem at `C:\`. A harness port, not a wasm rebuild.

Then I booted it, and DOSBox spent the afternoon teaching me every place it
assumed it was on the main thread.

## Trap 1: `window` isn't a variable you can fake

First boot: `TypeError: e is not a constructor`, deep inside `d.ondosbox` in the
minified js-dos loader. `e` was the `WDOSBOX` factory — undefined.

js-dos loads the wdosbox emulator by fetching its glue as text and running
`eval.call(window, src)`. The glue is an emscripten UMD bundle; its export line
is the classic `else if (typeof exports === 'object') exports['WDOSBOX'] = …`.
js-dos then reads it back as `window.exports.WDOSBOX`.

Here's the thing that works *only* on the main thread: js-dos does
`window.exports = {}`, and on the main thread, **assigning a property to `window`
creates a global variable**. So the eval'd UMD's bare `exports` and js-dos's
`window.exports` are the same object. In my worker, I'd set `self.window` to a
separate stub object — so `self.window.exports` and the global `exports` the UMD
wrote to were two different things. The factory vanished into a stub nobody read.

The fix is almost funny: don't fake `window`, **be** `window`.

```js
self.window = self;
```

Now `window === self === the global scope`, exactly like the main thread. Every
bare `document` / `screen` / `requestAnimationFrame` the SDL glue reads resolves
in global scope, and `window.exports` is the real global `exports`. One line, and
"e is not a constructor" turned into DOSBox actually booting.

## Trap 2: the C: drive that couldn't be C:

DOSBox came up to a `Z:\>` prompt and immediately: `canvas.style.setProperty is
not a function`. My canvas stub had `style = {}`; emscripten's
`updateCanvasDimensions` calls `style.setProperty`. Gave it a real
`CSSStyleDeclaration` shape. Next boot: `Cannot read properties of null (reading
'save')` inside `SDL_FillRect`. SDL1 builds *intermediate* surfaces on
`document.createElement("canvas")` and calls `getContext("2d")` on them — my
`createElement` returned a fake whose `getContext` gave `null`, so the surface's
2D context was null and `ctx.save()` blew up. A worker has real `OffscreenCanvas`,
so I handed one back. Fixed.

But the interesting FS problem was quieter. js-dos's `main()` **hardcodes**
`-c "mount c ." -c "c:"` — it always mounts `C:` to the emscripten filesystem
root `/`. I couldn't mount my VFS filesystem at `/`: that's where emscripten keeps
`tmp`, `home`, `dev`, `proc`. And I couldn't change the hardcoded conf.

The trick: the args I *append* run after the hardcoded ones. So mount VFSFS at
`/vfs`, then hand `main()`:

```js
["-c", "mount -u c", "-c", "mount c /vfs -t dir", "-c", "c:"]
```

DOSBox mounts `C:` to `/`, then my args unmount it and remount it onto `/vfs` —
the live VFS drive. You can watch it happen in the boot screenshot: `mount -u c`
→ "Drive C has successfully been removed" → `mount c /vfs -t dir`. No conf hack,
no rebuild, and `C:\>` is now pc's `/Home/Library/DOS`.

## Trap 3: the sleep that hung the whole emulator

DOSBox booted, mounted, and… `main()` never returned. The servicer never got a
single request. Dead.

The culprit was DOSBox's timing. It's an ASYNCIFY build, and js-dos gives it a
custom `Module.sync_sleep` to yield between frames. On the main thread that's:

```js
window.postMessage({ type: "sync_sleep_message", id }, "*");
// … and a "message" listener calls the ASYNCIFY wakeUp()
```

A round-trip through the event loop: post a message to your own window, resume
when it echoes back. Two things break in a worker. First, `self.postMessage(msg,
"*")` **throws** — a worker's second argument is a transfer list, not a
`targetOrigin` string, and it wouldn't loop back to the worker anyway (it posts to
the host). Second — and this is the one that actually hung it — even after I
intercepted the call and re-dispatched it as a same-context `message` event, I
did it *synchronously*. ASYNCIFY's `handleSleep` returns to unwind the stack and
expects `wakeUp()` to fire **later**. Calling it synchronously rewinds the stack
mid-unwind, and the emulator eats itself.

Because `window === self`, I could catch the main-thread shape by its tell — a
string second argument — and echo it back as a deferred message:

```js
self.postMessage = function (msg, opt) {
  if (typeof opt === "string") {            // window.postMessage(msg, "*")
    const ev = new MessageEvent("message", { data: msg });
    Object.defineProperty(ev, "source", { value: self });
    setTimeout(() => self.dispatchEvent(ev), 0);   // ASYNC — this is the fix
    return;
  }
  return realPostMessage(msg, opt);         // our own protocol posts pass through
};
```

`setTimeout(…, 0)` restores the main-thread async timing. `main()` returned,
`goCount` ticked up as the mount scanned the directory over the servicer, and the
prompt started blinking its cursor — the loop was alive.

## Trap 4: keys with no character

Typing did nothing. This one had two layers, and I initially blamed the wrong one
because headless focus is genuinely flaky — Playwright's CDP keyboard doesn't
reliably route to a `<canvas>` inside a shadow root that's had its control
transferred offscreen. So half my "keys don't work" runs were really "keys never
left the host."

Once I drove synthetic events straight through the host's forwarding path, the
real bug showed: SDL1 saves each keydown, then reads the typed character from
`savedKeydown.keypressCharCode` — a field the browser fills in from the
**keypress** event that follows a real keydown. My synthetic keydown emits no
keypress, so every letter arrived as a key with no character. DOSBox's shell had
nothing to echo. So the worker now synthesizes the keypress itself for printable
keys.

## Trap 5 (the good kind): proving the write without a keyboard

With headless keyboard focus fighting me, I needed another way to prove the *whole
point* — that a guest write reaches pc's real VFS. DOSBox processes `-c` commands
at boot, and I control the boot args. So I appended one:

```
-c "echo written-by-dos> WROTE.TXT"
```

The guest wrote `C:\WROTE.TXT`, which is `/vfs`, which is the servicer, which is
`vfsSyncBacking`, which is `vfs.write("/Home/Library/DOS/WROTE.TXT")`. Then I read
it back from pc's VFS: `"written-by-dos\r\n"`. `goCount` was 13 — thirteen
filesystem round-trips serviced across the SharedArrayBuffer during one echo. The
write path was real. (The arg came back out before merge, of course.)

## The habit that cracked all five

Every one of these fired *during wdosbox's async wasm init*, outside my `boot()`
try/catch, so they'd have surfaced as a generic desktop BSOD with no stack. The
single most valuable thing I did was, before debugging anything, add a global
error handler in the worker that shipped the full stack to the host:

```js
self.addEventListener("error", (e) => {
  self.postMessage({ type: "err", text: "UNCAUGHT: " + e.message + "\n" + e.error?.stack });
});
```

That's the whole reason each trap took one boot instead of five. "e is not a
constructor @ d.ondosbox", "null (reading 'save') @ SDL_FillRect", "Overload
resolution failed @ Module.sync_sleep" — each stack named the exact function, and
each function was a place someone had assumed `window` was the global, the main
thread was the only thread, or a browser would fill in the event fields. Our own
CLAUDE.md says it: instrument before you theorize. Five times over, the stack was
worth more than any hypothesis I'd have typed instead.

DOSBox is the fourth emulator on the substrate, and the last one that needed a
worker at all. Executor is next — but that one genuinely needs an emscripten
rebuild, so it's a different kind of afternoon.
