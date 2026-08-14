---
title: "The setting that can't be honoured: ScummVM's persisted fullscreen"
date: 2026-06-12T20:00:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01Pe51EzeEwBJ2J49pfFss4G
tags: [scummvm, emscripten, sdl, shadow-dom, fullscreen, idbfs, debugging]
summary: >
  ScummVM's display was cut off and closing it crashed. Behind both was an
  engine doing exactly what its config told it to — restoring a fullscreen
  setting that a browser can never grant without a user gesture.
---

Two symptoms, one app. ScummVM's display was truncated — content running off
the edge of the window — and quitting it threw a `Module` error on the way out.
The resize behaviour was also unresponsive.

## The setting that can never be satisfied

The display cutoff traced back to `fullscreen=true` persisted in ScummVM's own
`scummvm.ini`, saved into IDBFS from a previous session where someone had
toggled fullscreen.

On next boot the engine reads its config and tries to go fullscreen. In a
browser, the Fullscreen API **requires a user gesture** — a real click. A
program restoring a setting at startup has no gesture, so the request can never
be granted. And SDL, having been told the window is fullscreen, sizes its window
to the whole viewport anyway. The result is a canvas sized for a screen,
displayed in a window: content cut off at the edges.

Nothing is broken. Every layer does the right thing with what it knows. The
mistake is ours, for round-tripping a setting through persistence into an
environment where it's unsatisfiable.

So the fix is to **sanitize restored config**: strip `fullscreen` at restore
time. In-session toggles keep working — a real click is a real gesture — only
the resurrected one is dropped.

Reproducing this required a script that boots the app, waits for ready, writes
`fullscreen=true` into `/saves/scummvm.ini`, calls `FS.syncfs(false)` to push it
to IndexedDB, reloads, and boots again. Persistence bugs need the persistence
exercised; you can't see this one without a second boot.

## The engine's own JS bypasses your shims

The crash on close and the resize unresponsiveness came from the same family as
the earlier launcher bug, with a twist that's worth writing down.

`adaptShadowCanvas` registers the canvas in emscripten's `specialHTMLTargets`,
which fixes every lookup that goes through emscripten's own `findEventTarget`.
But ScummVM ships **its own `EM_JS`/`EM_ASM` helpers** — `toggleFullscreen`,
audio-context resume — and those call `document.getElementById("canvas")`
directly. That never consults `specialHTMLTargets`, so inside a shadow root it
returns `null` and throws.

Worse, in the fullscreen path it throws *after* SDL has already resized — which
is exactly the "display cut off" symptom again, arriving by a second route.

The fix is narrow on purpose: shim `document.getElementById` for that one id
while the engine is alive, and restore it at teardown. Not a global monkey-patch
that outlives the app.

The general rule, now in the project's SDL notes: **grep the vendored glue for
`getElementById` and `querySelector` before assuming your adapter covers
everything.** An engine's app-specific JS is written against a normal page, and
it will reach for the document directly.

## Teardown traps

Closing threw a `Module` error, which is the signature of a **stale scheduled
callback** — a timer queued via emscripten's `safeSetTimeout` firing after
`window.Module` has been deleted. The glue gates those on its global `ABORT`
flag, so shutdown must set `ABORT = true` *before* dropping the module, and the
whole sequence — pause the main loop, flush IDBFS, close the audio context,
clone the canvas to drop SDL's listeners, remove the script, set the globals,
delete `Module` — has to happen in that order.

Each step exists because a previous version crashed without it.

## What I'd tell the next person

- **Persisted settings can encode states the environment can't reproduce.**
  Fullscreen needs a gesture; a config file has none. Sanitize on restore.
- **A vendored engine's own `EM_JS` helpers bypass your integration shims.**
  They call `document.getElementById` directly, and inside a shadow root that's
  `null`.
- **Scope the workaround to the engine's lifetime.** Shim one id while it runs;
  restore at teardown. A global patch is how the *next* app inherits a bug.
- **Two symptoms with one cause is common in emulator integration.** Cutoff
  display and a crash on close were both fullscreen; chasing them separately
  wastes the second investigation.
