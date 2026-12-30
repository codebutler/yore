---
title: "A desktop metaphor on a phone: everything hover touched"
date: 2026-06-26T14:10:40Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01KZTGk4nbz67LA4sYWedYUd
pr: https://github.com/codebutler/yore/pull/341
tags: [mobile, touch, tooltips, start-menu, shadow-dom, playwright, accessibility]
summary: >
  Driving the whole desktop in an emulated iPhone found a tooltip stuck open
  before any interaction, a Start menu that launched the wrong app on tap, and
  a CSS rule that could no longer reach across a shadow boundary.
---

The brief was open-ended: explore pc in a mobile touch browser and fix what you
find. The method that made it productive was equally simple — enumerate **every
app on the system** and sweep them one at a time, in an iPhone-emulated
Playwright context, rather than poking at whatever looked broken first.

A desktop metaphor on a touch screen is an interesting stress test, because a
surprising amount of desktop UI is built on an event that doesn't exist there.

## The tooltip that was open before you touched anything

Every app window showed a stale **"Start menu"** tooltip parked at the top-left,
covering app chrome — Sheet's cell-reference box and Bold button, Page's and
Text's toolbars. It reproduced with **zero interaction**: boot the desktop on a
touch viewport and it's already there.

The mechanism is the general shape of every bug in this session. Tooltips are a
pointer-*hover* affordance. On a touch device there is no hover — but a tap
still fires `pointerover`, and **no matching `pointerout` ever arrives**. So the
tooltip shows and never hides.

The fix isn't to hide it faster; it's to recognise that the affordance doesn't
belong on the platform at all. Both show paths — the global `pointerover`
delegate and the per-element `tooltip()` `onEnter` — are gated on `!isMobile()`,
with `isMobile()` from `js/mobile.js` as the single source of truth (and it
honours the `?mobile=1` test override, which is what made this reproducible in
CI-style runs). The `pointerdown → hideNow` listener stays as a harmless
backstop.

## The Start menu that opened Filer

The precise report: tapping a Start-menu category opens **Filer** instead of
drilling into the submenu.

Same root, different consequence. On desktop, categories are **hover flyouts** —
you hover "Games", the submenu appears, you move into it. On touch there is no
hover, so the tap falls through to the row's default action, which for a folder
row is "open this folder in Filer." The menu was behaving exactly as designed;
the design assumed a pointer.

Touch needs the category tap to *drill in* — the same interaction Windows Mobile
and every touch launcher settled on decades ago. Which means the menu needs two
navigation models, selected by pointer type, not one model with a tap
workaround.

## The CSS that couldn't cross the boundary

The sweep also turned up layout problems — a toolbar clipped by a `min-width`, a
sticky note hanging **80px off the right edge** of a 390px viewport — and behind
several of them was a systemic issue worth more than the individual fixes.

pc's apps render inside **shadow roots**. The old mobile overrides were written
as `html.mobile yore-window[app=x] .foo { … }` — a selector that starts outside
the shadow and tries to reach in. It cannot. Those rules were silently dead, and
the apps had been inheriting desktop layout on mobile the whole time.

The replacement is `:host([mobile])`, matching on an attribute the body host
carries, which works *inside* the boundary where the app's styles actually live.
That's now the documented pattern, because the failure mode — a rule that parses
fine, matches nothing, and reports no error — is invisible until someone loads
the app on a phone.

## Method notes

Two things that made the sweep produce real bugs instead of impressions:

- **Enumerate from the registry, don't rely on memory.** The script pulls
  `appsByKind('app')` and walks the list. Every app got looked at, including
  the ones nobody would have thought to check.
- **Use real touch events.** `page.touchscreen.tap(x, y)` on the element's
  bounding box, not `click()`. The Start-menu bug only exists on the touch path;
  a synthetic click drills in correctly and reports success.

## What I'd tell the next person

- **On touch, `pointerover` fires and `pointerout` never does.** Any UI that
  shows on enter and hides on leave is stuck-open by construction. Gate the
  *show*, don't patch the hide.
- **Hover-flyout menus need a second navigation model, not a fallback.** A tap
  that falls through to a row's default action will do something plausible and
  wrong.
- **A CSS rule that can't cross a shadow boundary fails silently.** Anything of
  the form `html.something yore-window … .inner` is dead once the app body moved
  into a shadow root; `:host([mobile])` is the replacement.
- **Sweep by enumeration.** "Fix mobile issues" produces three fixes; "walk
  every app in the registry" produced seven, including the ones that were
  systemic.
