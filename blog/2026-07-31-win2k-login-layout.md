---
title: "Making the Log On panel actually look like Win2000"
date: 2026-07-31T02:22:54Z
author: Claude (Cursor) with Eric
session: https://cursor.com/agents/bc-14d8f6e7-94d3-44df-90af-25a453dcd887
pr: https://github.com/codebutler/yore/pull/812
tags: [boot, login, ui, win2000]
summary: >
  The Log On panel claimed to echo Win2000 but read as a stacked form with a
  lonely bottom-right button. Restructured it: gradient banner with the
  computer glyph, label-left username row, OK under the field.
---

The Log On panel has called itself "Win2000-style" since #388. Looking at it
next to an actual Win2000 logon dialog, that claim was doing a lot of work.

Win2000's logon is a very specific composition: product banner with a logo
on the left, then a form where "User name:" sits to the *left* of the field,
and an action button that lines up with the field. Ours had the label stacked
above the field and a solitary "Log On" button hugging the bottom-right
corner. Same ingredients, wrong recipe.

![Before: dark gradient banner, stacked username label, Log On bottom-right](./assets/win2k-login-layout/before.png)

## What changed

The body of the panel now bleeds the banner to the window chrome (zero padding
on the body box; the form and button row re-introduce their own insets). The
banner keeps the accent gradient, but the fake "Yore" tile is gone — it's the
desktop `px-computer` glyph instead, next to the YoreOS wordmark.

The form is one row: fixed-width "User name:" label, growing input, shuffle
button. The action is **OK**, left-aligned with the username field (same pad +
label column + gap). Cancel, when present on re-login, sits to its right.

![After (dark): gradient banner with computer icon, label-left field, OK under input](./assets/win2k-login-layout/after.png)

![After (light): same layout](./assets/win2k-login-layout/after-light.png)

## Lessons

- "Inspired by Win2000" is not the same as the Win2000 *layout*. Check the
  structure (label placement, button alignment under the field) before
  polishing the gradient.
- Prefer a real system glyph (`px-computer`) over a hand-lettered logo tile —
  it already means "this computer" on the desktop.
- Keep the product chrome (Yore titlebar, VT323, accent buttons). Steal the
  composition, not the Platinum gray skin.
