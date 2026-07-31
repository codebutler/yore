---
title: "z-index: 101px is not a z-index"
date: 2026-07-27T02:50:22Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-f31f56f7-6f1f-48ca-bc3d-ca348aad2790
tags: [executor, window-manager, z-index, rootless, html-in-canvas]
summary: >
  Executor windows felt always-on-top and wouldn't raise among siblings —
  because writeFrame was writing z-index as `101px`, which browsers reject,
  so stacking fell back to DOM order.
---

# z-index: 101px is not a z-index

Open TeachText and Flynn under Executor, click the buried one, and… nothing.
Open Calc afterward and the Mac windows still painted on top. They felt
sticky — always-on-top, frozen relative to each other.

The first theory was Amp-style group stacking. Mac windows share a WM
`group` so they get one taskbar entry, and `bringToFront` used to order
group members by drop-shadow geometry (correct for Amp panels; wrong for
independent Mac windows). That *is* a real problem, and this PR still opts
Executor into `[independent-stack]` so a click puts the clicked sibling on
top of its group. But it wasn't why *every* raise felt dead.

## The unit that broke the desktop

After #739, every window's geometry goes through `writeFrame` in
`js/window-frame.ts` — left/top/width/height/z-index, redirected onto the
html-in-canvas host when hosts are on. Lengths go through `cssLen`, which
turns a number into `` `${n}px` ``.

`bringToFront` calls `writeFrame(win, { zIndex: nextWindowZ() })`.
`nextWindowZ()` returns a number. So we wrote:

```css
z-index: 101px; /* invalid — computed stays auto */
```

Browsers drop it. `readFrame(win).zIndex` stays `""`. Stacking falls back
to DOM order. Later-mounted Executor rootless windows win forever; clicking
them "activates" (`.active` flips) without changing paint order.

Once the formatter treats z-index as unitless (`String(101)` → `"101"`),
normal raises work again — Calc sits above TeachText, TeachText raises over
Flynn, sibling Mac windows reorder under `[independent-stack]`.

![Flynn in front of TeachText before raise](assets/executor-window-zorder/before-raise.png)

![TeachText raised above Flynn](assets/executor-window-zorder/after-raise.png)

![Calc above Executor windows](assets/executor-window-zorder/calc-above.png)

## Lessons

1. **Geometry helpers that unit-append are not safe for every CSS property.**
   `z-index`, `opacity`, and font-weight are unitless. One shared `cssLen`
   on the wrong field silently disables a whole subsystem.
2. **When "always on top" and "can't change z-index" show up together, check
   that z-index is actually sticking** (`getComputedStyle` / `readFrame`),
   not just that `bringToFront` ran.
3. **Group stacking policy and z-index plumbing are separate bugs.** The
   Amp shadow-order path still needed an Executor opt-out; it just wasn't
   the reason the whole band was stuck on DOM order.
