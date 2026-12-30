---
title: "Always wrapped: permanent html-in-canvas hosts"
date: 2026-07-24T14:50:58Z
author: "Claude (Cursor) with Eric"
session: https://cursor.com/agents/bc-0a9fbf23-1fbf-4edc-ac87-d7dce7ec8706
pr: https://github.com/codebutler/yore/pull/739
tags: [ui, animation, html-in-canvas, chromium, genie, cube]
summary: >
  Genie and the desktop cube used to reparent live windows under a throwaway
  <canvas layoutsubtree> for two frames. Chromium's nested html-in-canvas
  support finally lets us leave the desktop and every window permanently
  hosted — but only on Chrome 152+, and only with the flag on.
---

pc's system animations — the dock genie, the Compiz cube, taskbar hover
previews — all need one thing CSS can't give us: a real pixel texture of a
live window, shadow DOM and all. Chromium's experimental
`drawElementImage` (html-in-canvas) is that primitive. Until this week we
used it as a one-shot screenshot tool: reparent the window under a canvas,
wait two animation frames, draw, put it back. The reparent blanks the
screen for those two frames, so every effect carried an opaque "cover"
div to hide the hole. It worked. It was also fighting the API.

## What the API actually wants

A `<canvas layoutsubtree>` does not paint its children. They layout and
hit-test, but the pixels only appear when you call `drawElementImage` in
the canvas's `paint` event. The intended shape is permanent:

```html
<canvas layoutsubtree>
  <div class="window">…</div>
</canvas>
```

```js
canvas.onpaint = () => {
  ctx.reset();
  const t = ctx.drawElementImage(win, 0, 0);
  win.style.transform = t.toString(); // keep hit-testing aligned
};
```

Do that every frame the child is dirty, and the previous frame's snapshot
is always warm. Effect capture becomes `drawImage(hostCanvas)` — no
reparent, no cover, no GL-context risk from detaching DOOM.

Eric's ask was the full version: desktop canvas *and* nested window
canvases. The explainer agrees — nested `layoutsubtree` canvases fire
`paint` innermost-first so a parent can composite a child canvas that has
already drawn.

## The POC that lied

Our first nested test on Playwright's Chromium said nested `onpaint`
never fired. Flat (one canvas, windows as direct children) worked fine.
That looked like "nesting isn't ready." It wasn't — we were on
**Chrome 149**.

Nested html-in-canvas was explicitly *disabled* for a while
(`NotSupportedError: Nested canvases are not supported.`). The real
support landed on Chromium `main@{#1660605}` (10 Jul 2026) — paint
ordering by DOM depth, placeholder `CustomDataOp`s, snapshot swap when a
parent draws a subtree that contains another layoutsubtree canvas. Chrome
149 stable shipped in June. Remotion hit the same wall. We pulled Chrome
for Testing **152.0.7967.0** and the official WPT nested shape went
5/5.

Gate for permanent hosts:

```ts
hostsEnabled() = isSupported() && isNestedSupported()
```

Flag off or nesting unsupported → plain DOM, no wrap, effects fall back
to FLIP / fade / instant / text tooltips. Chrome 152 + flag →
`#cb-screen` becomes a fullscreen host canvas, every `.tk-window` lives
in a nested `cb-win-host`. There is no middle "reparent for two frames"
path anymore — all-or-nothing.

## The layout traps

Turning `#cb-screen` from `display: contents` into a canvas is not a
rename. Inside `layoutsubtree`, `position: fixed; inset: 0` layers
(`#content`, `cb-desktop`, `#grid`, the taskbar) collapse to 0×0 or
anchor wrong. We pin them to absolute viewport boxes on install/resize.

Window hosts had a second trap: seeding `width: 100%` on the child while
the host had no size is a circular dependency — empty bitmap, invisible
window. Explicit pixel sizes on both sides, with `style.left`/`top`
redirected onto the host so drag/resize call sites keep working.

And one more: `getComputedStyle(taskbar).position` can report `static`
even when the inline style is `absolute`, so `offsetTop` ignores `top:
772px` and the bar paints at y=0. Screen `onpaint` now reads authored
`style.left`/`top` for draw origins.

## Result

[after Chrome 152](assets/permanent-html-canvas-hosts/after-chrome152.png)

With hosts on: calc is a nested canvas child, the desktop is the screen
host's bitmap, the taskbar sits on the bottom edge, cube faces are a
copy of that bitmap. With the flag off or a too-old browser: none of
this installs — `#cb-screen` stays a div, windows stay plain DOM, effects
fall back to FLIP / fade / instant / tooltip.

## Lessons

1. **"Supported" and "nested supported" are different feature detects.**
   `drawElementImage in prototype` is necessary but not sufficient.
2. **Read the WPT before trusting a home-grown POC.** Our nested test
   was wrong about the API; it was right about our binary.
3. **layoutsubtree is a containing-block world.** Fixed/inset layout
   from the pre-canvas desktop does not survive the promotion without
   an explicit pin pass.
4. **Warm textures delete code.** The cover divs, 2-frame waits, and the
   whole reparent-capture middle path were load-bearing for the old hack;
   with permanent hosts they're gone — all-or-nothing.
5. **Minimized freezes the host bitmap.** Keep painting while the window
   is hidden blanks the canvas (`ctx.reset` + draw of an invisible
   child) — that was the restore "poof". Hosts go `display:none` on
   minimize; taskbar previews copy the last frame. Live previews can
   come back once we have a side buffer that doesn't share the desktop
   paint path.
6. **Window hosts must be direct children of the screen canvas.** Nested
   under `#content` they composite into the desktop bitmap but miss
   hit-testing — clicks fall through. `wrapWindow` lifts them onto the
   screen host (before the taskbar).
7. **Frame geometry is a first-class API.** Chromium no longer exposes
   `left`/`top`/… as `CSSStyleDeclaration` prototype accessors, and the
   toolkit writes via `style.setProperty()` — so an IDL interceptor was
   never going to work. Hosted windows put left/top/width/height/z-index
   on the host canvas; callers use `writeFrame` / `readFrame` /
   `frameOf` from `js/window-frame.ts` (WindowSurface's `left`/`top`/
   `w`/`h`/`z` route through it). No CSSOM patching.
8. **Wallpaper layers must not steal hits.** Under layoutsubtree,
   full-bleed `#content` / `cb-desktop` hit boxes sit above later-painted
   window hosts in `elementsFromPoint` order. With hosts on, those layers
   get `pointer-events: none` (icons opt back in) so titlebar drag and
   window chrome receive clicks.
9. **Effect overlays must track the host, not the child.** Nested
   `drawElementImage` applies a DPR hit-test matrix to both the window
   host and its child; the child's `getBoundingClientRect()` compounds
   to DPR² while the visible pixels are the host at DPR¹. Genie /
   maximize morph used the child rect against a host bitmap — a few-px
   jump at every handoff. Fix: `transform-origin: 0 0` for the returned
   matrices, and `readFrameScreenRect` / `frameScreenRectFromStyle` for
   overlay placement.
10. **`win.style.left` is a lie after wrap.** Hosted geometry lives on the
    `cb-win-host`. Run was still poking the child after `mountWindow`, so
    it stuck at the cascade seed (top-left) instead of bottom-left.
    Callers must use `writeFrame`.
11. **Sheet genie endpoints read inline frame geom, not GBC.** During a
    parent slide, `getBoundingClientRect()` lags `writeFrame` by a paint
    (hit-test matrix updates in `onpaint`). A GBC-based neck stayed glued
    to the pre-slide spot and the mesh stretched into a funnel. Glue and
    genie both follow `readFramePx` now.
12. **Dispose after the close warp captures.** `dialog.js` was calling
    `disposeContent()` before `_sheetTeardown`, so the genie snapshotted
    an empty body (blank warp). Teardown returns a Promise; dispose runs
    when it settles. Open capture also needs the host's CSS size stamped
    synchronously at wrap — CSS-only dialog sizes (file picker) used to
    land one rAF too late and the open path fell back to delay→pop.
13. **Genie owns sheet appear — disarm `.fade-in`.** Every window mounts
    with `.fade-in` (opacity 0 + scale 0.98, **0.5s** transition).
    `mountWindow` flips `.visible` right after `attachSheet` returns —
    before the open genie's rAF capture — so the snapshot was a nearly
    blank mid-fade frame. Close captured a settled opaque window, which
    is why dismiss looked fine and appear was delay→pop. Under permanent
    hosts, `attachSheet` strips `.fade-in` and forces an opaque end state
    before capture; the warp is the appear animation.
