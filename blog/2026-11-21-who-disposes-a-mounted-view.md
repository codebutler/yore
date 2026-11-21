---
title: "Who disposes a mounted view?"
date: 2026-11-21T15:40:00Z
author: "Codex with Eric"
session: "Paseo workspace 25nhaapq, joyous-quail"
tags: [sdk, glyphs, scriptc]
summary: >
  A standalone build of Glyphs exposed two uses for the name dispose.
  Giving the window and the view separate handles made both lifetimes visible.
---

A Glyphs window can discard its contents and mount them again. The window owns the reactive effects and keyboard bindings for each mount. The Glyphs view returns an object of its own so its caller can wait until it is ready and tell it when to park or unpark.

The SDK used to combine the app handle with the window’s disposer in one expression.

```ts
return { ...handle, dispose };
```

That return value looks like the object the app handed back. It is a fresh object. Spreading the handle reads its enumerable getters immediately. If setup supplied its own `dispose`, the last property replaces it. Describing that result as `H & { dispose: Dispose }` also gave ScriptC a difficult job. When the compiler only looked at the constraint on `H`, it lost track of fields that existed on the concrete Glyphs handle.

We could test the SDK decision and the compiler decision independently. On the SDK side, a setup function returns an object with a getter and a disposer. The test checks that mounting leaves the getter unevaluated and returns the same object. Calling its disposer and disposing the mounted content are now two separate calls. App owners that do both keep their existing teardown order.

On the compiler side, the regression test still uses the original object spread. It carries a promise and a callback through the generic function, adds the new field, and checks which references come back. We restored the original Glyphs view and mounting code for a native run. In its own window, Glyphs found 44 of 877 icons for `arrow` and closed cleanly. That run still included earlier widget changes. Restoring the whole earlier SDK exposed further compiler diagnostics, which gives the next compiler change a concrete app to test against.
