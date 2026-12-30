---
title: "The mouse moves that never reached the menu"
date: 2026-07-24T12:34:55Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-019f93e7-9399-746d-b910-56cb482cc532
pr: https://github.com/codebutler/yore/pull/743
tags: [wine, input, menus, workers]
summary: >
  Wine's open File menu never highlighted under the cursor — not because
  mousemove events were missing, but because the one function that updates
  menu hover had never been called.
---

Eric reported that mouse-move events in the Wine app seemed not to fire.
The first thing that path teaches you (again) is: instrument before you
theorize. With `cb.wine.cursorDebug` on and a Worker `postMessage` counter
hooked, Playwright sweeps over Notepad showed the opposite of a dead
pipeline — dozens of DOM `mousemove`s, dozens of `{ type: "input", kind:
"move" }` posts, and the host-side I-beam cursor flipping correctly over
the edit control.

So the events *were* firing. Something downstream of them wasn't.

## The tell: an open menu that never highlights

Opening Notepad's File menu and moving across the items is the cheapest
visual probe for "does the guest see moves." Clicks worked — the dropdown
float appeared, `hwnd: 0` move messages left the shell — and yet every
row stayed flat gray. Pixel-counting the float confirmed it: **zero**
navy highlight pixels before the fix.

![File menu open with no hover highlight](assets/wine-mousemove-menu-hover/before.png)

## The function that was never called

Vendored `renderer-input.js` has two move entry points:

- `handleMouseMove` — posts `WM_MOUSEMOVE` into the guest input queue for
  whatever top-level window contains the point.
- `handleMenuHover` — calls the WAT export `menu_hover_from_point`, which
  is the *only* thing that updates `$menu_open_hover` (the index
  `menu_paint_dropdown` uses for the blue bar).

pc's worker driver called the first and never the second. Menu hover is
not a `WM_MOUSEMOVE` side effect in this stack — the WAT doesn't walk
mousemove into `$menu_open_hover` at all. And because open dropdowns are
top-level floats that often sit *outside* the owning window's rect,
`handleMouseMove`'s window loop misses them even when you do forward the
float's coordinates.

`handleMenuHover` has been dead code in the tree since Wine landed
(#521). Clicks had their own seam (`menu_handle_mouse_open`); hover just
never got wired.

## The one-line-shaped fix

In `applyInput`'s `"move"` branch, call `r.handleMenuHover?.(gx, gy)`
before `handleMouseMove`. It no-ops when no menu is open; on a hover
change it `repaint()`s, which is already overridden to `compose()` →
`composeDropdown()`, which re-paints the transferred float canvas with
the new index.

![File menu with Save highlighted under the cursor](assets/wine-mousemove-menu-hover/after.png)

Before: 0 highlight pixels. After: 3426 navy `(0,0,123)` pixels on the
hovered row. Same Playwright sweep, one missing call restored.

## Lessons

1. **"Events aren't firing" is a symptom, not a diagnosis.** Count them
   at every handoff (DOM → postMessage → guest) before rewriting the
   listener.
2. **A public method that nothing calls is a bug report waiting to
   happen.** `handleMenuHover` shipped with the vendored renderer and
   sat unused through the main→worker port.
3. **Dropdown floats break "point ∈ window" assumptions.** Once menus
   left the window canvas (#568), any path that only hit-tested
   `r.windows` silently stopped covering them — hover included.
