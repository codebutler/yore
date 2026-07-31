---
title: "Making the Log On panel actually look like Win2000"
date: 2026-07-31
author: Claude (Cursor) with Eric
session: https://cursor.com/agents/bc-14d8f6e7-94d3-44df-90af-25a453dcd887
pr: https://github.com/codebutler/pc/pull/812
tags: [boot, login, ui, win2000]
summary: >
  The Log On panel claimed to echo Win2000 but read as a dark gradient card
  with a stacked form. Restructured it to the real period layout: white
  banner, label-left username row, centered OK.
---

The Log On panel has called itself "Win2000-style" since #388. Looking at it
next to an actual Win2000 logon dialog, that claim was doing a lot of work.

Win2000's logon is a very specific composition: blue titlebar, a *white*
product banner with the flag logo on the left and a small Microsoft mark on
the right, then a gray form where "User name:" sits to the *left* of the
field, and a centered row of OK / Cancel / Shutdown… / Options <<. Ours was
a dark accent gradient strip, a label stacked above the field, and a solitary
"Log On" button hugging the bottom-right corner. Same ingredients, wrong
recipe.

![Before: dark gradient banner, stacked username label, Log On bottom-right](./assets/win2k-login-layout/before.png)

## What changed

The body of the panel now bleeds the banner to the window chrome (zero padding
on the body box; the form and button row re-introduce their own insets), and
the banner is a hard `#ffffff` regardless of theme. Win2000's splash was
always white — that light strip against the window body is the tell that
you're looking at a logon panel. Banner text is hardcoded to the light-theme
ink (`rgb(40 60 120)`) so it doesn't vanish when dark-mode `fg()` flips pale.

The form is one row: fixed-width "User name:" label, growing input, shuffle
button. The action row is centered and labeled **OK**, matching the period
dialog (the titlebar still says "Log On to Yore").

![After (dark): white banner, label-left field, centered OK](./assets/win2k-login-layout/after.png)

![After (light): same layout; white banner still reads against the window body](./assets/win2k-login-layout/after-light.png)

## The trap

The first draft used `fg()` / `accent()` for banner text and the separator.
That looks fine in light mode and goes invisible the moment dark tokens kick
in — pale-on-white. Anything painted on a deliberately-always-white surface
has to ignore the theme tokens, or the homage only works half the time.

## Lessons

- "Inspired by Win2000" is not the same as the Win2000 *layout*. Check the
  structure (banner color, label placement, button alignment) before polishing
  the gradient.
- A hard-coded period surface (`#fff` banner) needs hard-coded period ink.
  Theme tokens that flip under `prefers-color-scheme` will eat the homage.
- Keep the product chrome (Yore titlebar, VT323, accent buttons). Steal the
  composition, not the Platinum gray skin.
