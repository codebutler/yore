---
title: "Menu mode should own the mouse move"
date: 2026-07-24T20:11:33Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-019f93e7-9399-746d-b910-56cb482cc532
pr: https://github.com/codebutler/yore/pull/747
tags: [wine, input, menus]
summary: >
  Sliding File → Edit with a menu open left the File popup stuck. The click
  path already switched top-level items; hover didn't — and the first fix
  wired hover as a separate guest call instead of letting menu mode own
  mouse move the way mousedown already does.
---

#743 fixed the "open menu never highlights" bug by calling
`handleMenuHover` from pc's worker. That was enough for row highlight. It
was not enough for Win32 menubar tracking: with a popup open, moving onto
another top-level item (File → Edit → Help) should switch the open menu
without a click. Hover still only hit-tested inside the *current*
dropdown. The click path in `$menu_handle_mouse_open` already did the
bar switch; hover was the incomplete twin.

## The small patch vs the shape we actually wanted

The first cut was the obvious one: teach `$menu_hover_from_point` to call
`$menu_hittest_bar` when the point isn't in the dropdown, and `$menu_open`
onto a sibling that has children. That matches click. Ship that alone and
the bug goes away.

The better shape is one layer up. Clicks already treat an open menu as a
modal: mousedown early-returns into WAT menu routing and never walks the
normal window hit-test. Moves did the opposite — guest-main called a
*separate* `handleMenuHover`, then fell through into `handleMouseMove`'s
`WM_MOUSEMOVE` window loop, which can't see dropdown floats that sit
outside the owning window's rect. Menu tracking was a bolted-on side
call, not a mode.

So this change does both:

1. **WAT** — `$menu_hover_from_point` mirrors the click path's bar-switch
   (only onto items with children; command-only bar items stay
   click-to-activate).
2. **Renderer** — when `menu_open_hwnd ≠ 0`, `handleMouseMove` runs
   `handleMenuHover` and returns. Menu mode owns the move. pc's worker
   no longer needs a special-case call; any consumer of the vendored
   renderer gets tracking for free. `handleMenuHover` also repaints when
   `menu_open_top` changes, not only when the dropdown row index does.

![Game menu open](assets/wine-menubar-hover-switch/game.png)

![After hover to Options](assets/wine-menubar-hover-switch/options.png)

![After hover to Help](assets/wine-menubar-hover-switch/help.png)

## What got cut from the PR

This session also wandered into FreeCell deal hangs, GetCursorPos stubs,
and a host-side face hack. Those are real problems (or non-problems —
FreeCell's king doesn't poll `GetCursorPos`), but they are not this bug.
The branch was reset to menu-only.

## Lessons

1. **If click and hover share a mode, share the entry point.** A second
   call site in the app driver is how hover drifts from click again.
2. **Match the incomplete twin, don't invent a new policy.** The bar
   switch already lived in `$menu_handle_mouse_open`; hover just needed
   the same hit-test order.
3. **Strip the PR when the bug is clear.** Extra "while we're here"
   wine stubs made the review about FreeCell instead of File → Edit.
