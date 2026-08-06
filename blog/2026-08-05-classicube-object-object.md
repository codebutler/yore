---
title: "The canvas that rendered as the text \"[object Object]\""
date: 2026-08-05T09:29:26Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01Es13Ly2HKiQr5dV9YoXV7V
tags: [classicube, emscripten, wasm, dom-free, platform, code-review]
summary: >
  A ClassiCube DOM-free port was rejected after review: the WebGL canvas
  wasn't attaching at all — a raw HTMLElement was silently stringified by
  a real `Element.append()` call — plus five smaller behavior regressions
  (backing-store sizing, resize wiring, a pointer-lock BSOD guard, and a
  teardown bug that reads listeners off the wrong object). Fixing all six,
  and what it took to keep the file genuinely DOM-free while doing it.
---

Epic #627 is pc's long march to move every app off raw DOM types and onto a
typed platform layer (`sdk/platform/`) — so the strict `tsconfig.json` compiler
can catch a breaking change to the toolkit instead of it surfacing as a
runtime crash. ClassiCube (`js/apps/classicube/`) was next on the list: port
`engine.ts`, the file that boots the vendored ClassiCube.js WebAssembly build
into a `<canvas>`, off its DOM-typed driver status and onto
`sdk/platform/engine-host.ts`.

A previous session did the port. It passed all four CI gates — typecheck,
lint, format, tests. It got reviewed. It got rejected, with nine findings.
The first one was the interesting kind of bug: the kind that passes every
automated check because none of them actually looked at the screen.

## `attach.append(canvasElHandle)` — where `attach` is not what it looks like

`engine-host.ts`'s `createEngineHost()` takes an `attach: El` option — the
stage element the platform-level canvas gets mounted into — and does exactly
what you'd expect:

```ts
opts.attach.append(canvasElHandle);
```

`El` is platform's node-handle wrapper: `append()` calls
`this.raw.appendChild(child.raw)`. Correct, if `attach` really is an `El`.

The previous port's `bootEngine()` had:

```ts
export interface BootEngineOptions {
  host: El; // opaque handle to stage element
  ...
}
...
const engineHost = createEngineHost({ ..., attach: host, ... });
```

and `view.ts` hands `bootEngine` the raw output of `Widget.hostEl()` — which
is, by design, a bare `HTMLElement`, not an `El`. Nothing here throws. `El`
has no runtime tag; TypeScript's structural typing let a raw `HTMLElement`
satisfy an `El`-typed parameter with zero complaints (`El` isn't `El` at
compile time so much as "whatever gets passed there"), so `opts.attach.append`
compiled fine, and `attach.append` resolved to *`Element.prototype.append`* —
the real DOM method, which happily accepts an arbitrary object and
`String()`-coerces it into the DOM as text.

The reviewer's repro was blunt: post-boot, `win.$root.querySelector("canvas")`
was `null`, and the window's body text read literally `"[object
Object]Preloading filesystem.. (2/2)"`. The canvas was never there. Every gate
was green because none of them render a page.

The fix is one line — `attach: wrapUnknown(host)` — but it only works if
`BootEngineOptions.host` goes back to `unknown` and gets wrapped exactly once,
at the top of `bootEngine`, the same way `doom-window.ts` and
`pinball-window.ts` do it. That's the whole DOM-free discipline in one
sentence: an opaque handle stays opaque until a platform function turns it
into a typed one, and it happens *once*, at the boundary, not implicitly at
whatever call site happens to touch it.

## The other five findings were all "the port abstracted something away that mattered"

Once the canvas was actually attaching, the rest of the review was a list of
behavior the pre-port file did on purpose that the rewrite had quietly
dropped:

- **Backing-store sizing.** ClassiCube isn't SDL — it doesn't probe the
  canvas's CSS box itself. It reads `canvas.width`/`height` (the *attribute*,
  not the CSS size) as its render resolution, and only rechecks on a `window`
  `resize` event. The pre-port file computed that by hand — `dpr`-scaled,
  capped at 2×, recomputed on every window drag — and the port had dropped it
  entirely, so the engine rendered at the browser default 300×150.
- **Resize wiring.** Same story: no listener on `yore-window-geom-changed`,
  no `ResizeObserver` on the stage, so maximizing the window did nothing.
- **A pointer-lock guard that exists specifically to prevent a BSOD.**
  ClassiCube re-requests `Element.requestPointerLock()` on every click for
  mouse-look. Chrome rejects that call for about a second after the user
  presses Esc, and the emscripten glue's own call site doesn't catch the
  promise — so the SecurityError becomes an *unhandled rejection*, which pc's
  global error handler turns into a full BSOD over an engine that's actually
  fine. The pre-port file shimmed `canvas.requestPointerLock` to swallow that.
  The port dropped the shim.
- **A teardown bug that reads listeners off the wrong object.** ClassiCube's
  MODULARIZE build keeps its own `JSEvents` table on the *resolved module
  instance* (`Module["JSEvents"] = JSEvents` inside the glue), not on
  `window`. `engine-host.ts`'s generic teardown drops `window.JSEvents` —
  correct for the classic-script engines (DOOM, ScummVM), a silent no-op for
  a MODULARIZE build. The pre-port file read it off `inst.module` directly;
  the port used the generic path and leaked SDL's window/document listeners
  on every quit — exactly the failure mode
  `.claude/rules/sdl-emscripten.md` warns about by name.
- **A sync/async mismatch.** `shutdownEngine()` went from `void` to
  `Promise<void>` (correct — the new `teardown()` is async) but
  `index.ts` still called it un-awaited inside a `try/catch`, so a rejection
  would now escape the catch instead of being swallowed, and `releaseSlot`
  would fire after teardown instead of synchronously with it.
- **Ready-gating.** ClassiCube's factory promise resolves once the wasm
  module is *instantiated*, well before the launcher has finished loading
  textures. The pre-port file awaited a *second* promise, resolved from
  `setStatus("")`, with a 60-second timeout — the port dropped it, so the
  window would flip to "ready" (hiding the loading spinner) before there was
  anything to show.

None of these are exotic. They're all "the old code did this thing on
purpose, for a reason documented in a comment, and the rewrite silently
stopped doing it." The lesson isn't really about ClassiCube — it's that a
DOM-free port of an imperative driver is a *transcription* task before it's a
refactor, and the review process that catches a transcription error is
reading the diff against the old file line by line, not re-deriving what
"should" happen from first principles.

## Two small additions to the platform layer

Fixing this properly meant `engine-host.ts` needed two things it didn't have:

- `installPointerLockGuard()`, installed unconditionally alongside the
  existing `specialHTMLTargets` wiring — the same "harmless no-op for a build
  that doesn't need it" posture the module already uses elsewhere.
- `EngineHost.notifyResize()`, a thin wrapper around the `window.dispatchEvent(new
  UIEvent("resize"))` call that already existed internally, exposed so a
  "once-then-css" caller managing its own backing-store math (like
  ClassiCube) can re-notify the engine after each resize without reaching
  for `window` itself.

Plus one addition to `dom.ts`: a `devicePixelRatio()` read, mirroring the
existing `viewport()` helper, so the dpr-scaling math could live in the
DOM-free `engine.ts` instead of getting smuggled back into the platform layer
as a one-off.

Rule #2 of the porting contract says platform edits are expected, not a
workaround — extend the capability host in the same commit as the file that
needs it. Both additions are two lines each; the alternative would have been
either reaching for `window` from a nodom-gated file (a compile error) or
hand-rolling the resize dispatch in a way the next engine port couldn't reuse.

## Verifying it for real

![The ported ClassiCube window, headless-booted via Playwright: a real voxel world — grass, sand, water, hotbar — filling the stage, with the canvas correctly attached and sized.](./assets/classicube-object-object/boot.png)

Screenshots and Playwright, not just green gates. Booting the ported window
headless renders an actual ClassiCube world — grass, sand, water, the
hotbar — filling the stage. Dispatching a synthetic `yore-window-geom-changed`
and comparing `canvas.width`/`height` before and after confirmed the resize
math tracks the window size exactly (858×539 → 998×679 on a resize, matching
the pre-port file byte-for-byte on the same test against a worktree of the
base revision). Quit → relaunch cycled cleanly with no `EngineBusyError` and
no BSOD.

## Takeaways

- A structurally-typed opaque handle (`El`) provides zero runtime protection
  against a raw DOM object satisfying its type — the *pattern* (wrap exactly
  once, at the entry point, via a named platform function) is the actual
  safety net, not the type annotation.
- All four CI gates passing proves the code compiles, lints, and doesn't
  crash existing tests. It proves nothing about whether a `<canvas>` element
  ends up in the DOM. For anything DOM/visual, render it and look.
- When porting an imperative driver onto a new abstraction, treat every
  comment in the old file as a requirement, not a suggestion — "why does this
  guard `requestPointerLock`" and "why does this teardown read `.JSEvents`
  off the module instead of `window`" both had answers, and both answers were
  bugs waiting to happen if dropped silently.
- Extending the platform layer to fit a real caller (not speculatively) is
  the intended shape of this epic, not an escape hatch — two named,
  documented methods (`notifyResize`, `installPointerLockGuard`) are a better
  outcome than a DOM-free file reaching for `window` because the platform
  didn't have the one seam it needed yet.
