---
title: "Every click went to the desktop: Chrome changed how canvas children hit-test"
date: 2026-09-23T18:05:00Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_014fuYxZi5GNckh2kCEs8ccH
tags: [html-in-canvas, compositor, hit-testing, chromium, debugging]
summary: >
  Under the html-in-canvas compositor, nothing on the desktop could be clicked:
  every press landed on the host canvas itself. No pc commit caused it — a newer
  Chromium stopped hit-testing a canvas's children until the page registers
  them with `updateElementGeometry`. One call per drawn child fixed it.
---

The report was short: nothing on the desktop could be clicked. Windows,
taskbar buttons, the Start button — every press behaved as if it had landed on
empty desktop.

## Plain DOM said "works fine"

The first reproduction attempt used the sandbox's Playwright Chromium (149).
Titlebar, calculator keys and the Start button all received their
`pointerdown`, and the Start menu opened. A detour followed through the
last day's commits: the new Cyber FX overlay (`pointer-events: none`, so
not it), the z-band unification, and `hostModal`'s habit of snapshotting and
restoring `inert` on every `<body>` child — which *is* order-sensitive if two
modals close out of order, but a fresh boot through the Log On panel left
nothing inert.

The detail that mattered: Chromium 149 is too old for nested
`<canvas layoutsubtree>`, so `hostsEnabled()` was false and the whole
html-in-canvas compositor — which is what Eric runs — never installed. The
test was of a different desktop.

## Getting the real browser

Chrome for Testing publishes Canary builds; 156.0.8070.0 downloaded through
the proxy fine. With `--enable-features=CanvasDrawElement` the hosts came up,
and the bug reproduced exactly:

```
CANVAS.yore-screen-host|180,92      ← calc titlebar
CANVAS.yore-screen-host|150,341     ← calc "1" key
CANVAS.yore-taskbar-host|36.5,786.5 ← Start button
```

Every hit resolved to the host canvas, never to anything inside it. The same
run on Stable 154.0.8037.57 — the version the bug was reported on — failed
identically, so this is not a Canary-only wobble: the change has already
shipped to Stable.

## It isn't us

A twelve-line page with no Yore code — one `<canvas layoutsubtree>`, one
`<button>`, an `onpaint` that calls `drawElementImage` and copies the returned
matrix onto the button's CSS transform, exactly as `drawChild` does — showed
the same thing: `elementFromPoint` over the button returned the canvas.

The current WICG explainer explains why. The API grew a geometry model:
drawable children are *"initially not hit testable"*, and a child joins the
canvas's hit-test stack through `canvas.updateElementGeometry(el, …)`. The
explainer says `drawElementImage` runs that update automatically; in these
builds it does not (it still returns the old matrix instead). The same
builds expose `updateElementGeometry`, `captureElementImage` and the new
`content` attribute.

A small matrix on the repro page settled the shape of the fix:

| after `drawElementImage` | hit at the drawn spot |
|---|---|
| nothing | canvas |
| `updateElementGeometry(el, { canvasTransform })` | button, but at its *layout* spot — the transform was ignored |
| CSS transform (pc's existing path) + `updateElementGeometry(el)` | **button** |

## The fix

`drawChild` in `sdk/platform/compositor.ts` now ends with

```ts
(ctx.canvas as GeometryCanvas).updateElementGeometry?.(el);
```

No options: the canvas transform stays at identity and pc's CSS transform keeps
being the single source of the child's DOM position. Each call also moves the
element to the top of the hit-test stack, and the screen composite already
draws children back-to-front by z-index, so hit order tracks paint order —
raising Calc over Tasks moved the overlap's hits to Calc on the next
composite. Builds without the method skip it and hit-test by layout as before.

Checked afterwards, hosts on: titlebar, keys and Start all receive clicks,
empty desktop still reaches the desktop, and the idle hosts fire zero `paint`
events over two seconds, so the call did not bring back the repaint loop #978
removed.

## Lessons

- **Check which renderer path the test actually took.** "It works" from a
  browser where `hostsEnabled()` is false says nothing about the compositor.
- **A minimal page with no project code separates "we broke it" from "the
  platform moved".** Five minutes of that ended an hour of commit archaeology.
- **Experimental APIs move under you.** html-in-canvas is behind a flag and
  its spec is live; the explainer is worth re-reading whenever Canary behaves
  differently.
