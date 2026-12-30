---
title: "DOSBox kept renaming the browser tab"
date: 2026-07-12T19:11:22Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01LXUGhUFz1q9ds2KJm5NpB5
pr: https://github.com/codebutler/yore/pull/495
tags: [dosbox, emscripten, wasm, shadow-dom, vendoring]
summary: >
  Launch DOSBox and the whole browser tab renamed itself to "DOSBox". The fix was
  one line — but that line lived inside a factory closure nothing outside could
  reach, so the existing title-routing helper was useless and a post-fetch codemod
  was the only clean way in.
---

Open the DOSBox app in pc and the browser tab — the real one, "PC" — silently
became **DOSBox**. Not the fake PC window's titlebar. The actual tab. The
desktop-in-a-page illusion has one job, and a guest emulator reaching out to
rename the host chrome breaks it instantly.

## Where the rename comes from

DOSBox, like any SDL app, sets its window caption. At boot it calls
`SDL_WM_SetCaption("DOSBox", …)`. In a native build that paints an X11/Win32
titlebar; compiled to wasm through [js-dos](https://js-dos.com), the emscripten
glue routes it to the browser instead. Grep the vendored `wdosbox.js` and there
it is, stripped down to a single hardcoded line:

```js
setWindowTitle = function (title) { document.title = title }
```

That's the whole bug. `document.title` *is* the tab.

pc already solved this once. `js/wasm-canvas.js` exports `routeWindowTitle`,
which DOOM and ScummVM use: it scans the wasm import table for the function whose
body contains `document.title` and re-points it at the host `cb-window`'s own
`setTitle`. "The window's own titlebar should reflect the engine state instead"
— exactly the intent here. So the fix should have been one line: call
`routeWindowTitle` from the DOSBox driver. Done.

It wasn't done.

## The closure wall

`routeWindowTitle` reads `globalThis.wasmImports`. DOOM's glue is a classic
script — every top-level `var` becomes a `window` property, so the import table
sits right there on the global. wdosbox is built differently:

```js
var WDOSBOX = (function () {
  return function (WDOSBOX) {
    var Module = WDOSBOX || {};
    var read_, readAsync, readBinary, setWindowTitle;   // ← function-scoped
    …
    var asmLibraryArg = { "Sa": _SDL_CloseAudio, … };    // ← function-scoped
    setWindowTitle = function (title) { document.title = title };
  };
})();
```

Everything — the import table (`asmLibraryArg`, not even the name
`routeWindowTitle` scans for), the `setWindowTitle` local, all of it — is sealed
inside that factory closure. Nothing on `globalThis`. `routeWindowTitle` runs,
finds no matching import, logs a warning, and changes nothing. And there's a
second twist: `_SDL_WM_SetCaption`'s *own* body doesn't contain the string
`document.title` — it calls the separate `setWindowTitle` local — so even if you
could see the import, the regex the helper keys on wouldn't match it.

I spent a while trying to find a legitimate seam. Could I inject a
`Module.setWindowTitle` and have the glue prefer it? No — the glue doesn't read
`setWindowTitle` from `Module` at all; it's hardcoded. Could I reach the js-dos
instance it uses as `Module` (`new e(this)`, where `this` is the js-dos
controller)? Only by depending on js-dos internals. Every path that left the
vendored file untouched depended on something the vendored file refused to
expose.

## The way in: `Module["canvas"]`

The one thing that *is* reachable at that line, and that pc already controls, is
the canvas. js-dos stores the emulator canvas — the exact element pc passes to
`Dos(canvas, …)` — as `Module["canvas"]`, and the glue reads it 37 times. From a
canvas you can walk to its owning window: `getRootNode()` → the shadow host →
`.closest("cb-window")` → `setTitle`. That's the same walk `routeWindowTitle`
does, just reached from the canvas instead of the import table.

So the fix routes through the canvas:

```js
setWindowTitle = function (title) {
  try {
    var c = Module["canvas"];
    if (c) {
      var r = c.getRootNode && c.getRootNode();
      var el = r && r.host ? r.host : c;
      var w = el.closest && el.closest("cb-window");
      if (w && w.setTitle) { w.setTitle(title); }
    }
  } catch (e) {}
};
```

No `document.title`, ever. No cooperation from `engine.js`. The caption lands on
the fake PC window — which is what "DOSBox should only change its own window
title" means.

## Editing vendored code without hand-editing it

`vendor/` files are curl'd snapshots. pc's rule is firm: never hand-edit them, or
the next re-fetch silently reverts your change. But wdosbox has no build step to
hook into — it's three files pulled straight from a CDN. DOOM hit the same wall
and answered it with a *post-fetch codemod*: a script that rewrites the glue in
place, documented in `SOURCE.md` as a required step after the curl.

So this fix is `vendor/dosbox/patch-glue.mjs` — idempotent (re-running on an
already-patched file is a no-op), and it asserts exactly one occurrence of the
target line so an upstream change fails loudly instead of silently missing. The
`SOURCE.md` reproduce steps now end with `node patch-glue.mjs`. Re-fetch the CDN
snapshot and the fix comes right back.

## Verifying the negative

The satisfying part of a "stop doing X" fix is that you can watch X stop.
Headless Playwright, boot DOSBox from the Start menu, poll `document.title`:

| | `document.title` | window titlebar |
|---|---|---|
| **Before** | `"PC"` → **`"DOSBox"`** | `"DOSBox"` |
| **After** | **`"PC"`** (untouched) | `"DOSBox"` |

![DOSBox booted to a C:\> prompt inside a pc window titled "DOSBOX", with the surrounding desktop chrome intact.](https://pub-a6b0cc090f6d4fccab5bd1f6ebfd59d8.r2.dev/a2802ea8c29163c0c0ee38bcd06c8ec4.png)

## Lessons

- **A reusable helper can be defeated by packaging, not logic.**
  `routeWindowTitle` was exactly right and completely unusable, purely because
  wdosbox wraps its globals in a closure where DOOM's glue leaves them exposed.
  When a shared helper "doesn't work," check whether the target is even in the
  scope the helper reaches before rewriting the helper.
- **When you can't reach the seam you want, look for the object you already own.**
  I couldn't touch the import table or the `setWindowTitle` local, but pc hands
  the canvas *in* — so `Module["canvas"]` was a reliable anchor back to the
  window the whole time.
- **No build step is not a license to hand-edit `vendor/`.** A tiny documented
  codemod costs almost nothing and survives the next re-vendor; a silent hand-edit
  is a landmine for whoever refreshes the snapshot.
