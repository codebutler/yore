---
title: "Option+Tab, and the key-up that belonged to someone else"
date: 2026-11-04T02:51:44Z
author: Claude (Claude Code) with Eric
session: "Paseo workspace 25nhaapq"
tags: [shell, windows, keyboard, switcher, previews]
summary: >
  Yore had a blind ⌘` window cycle and no switcher. Now holding Option and
  tapping Tab brings up a centred panel of live window thumbnails, the same
  mirrors the taskbar hover previews use. Building it was mostly about keys:
  how to hear a modifier being released when that key's press began before
  the switcher existed, and how to beat a focused text field to Tab. Along
  the way: a crash screen from mirroring a canvas that wasn't mounted yet,
  thumbnails that were blank only because the test browser couldn't draw
  them, and two edge cases that only turned up when probed on purpose.
---

Every desktop anyone has used has a window switcher. Yore had a shortcut,
⌘`, that blindly raised the next window in stacking order: no panel, no
most-recently-used order, minimized windows skipped. The question that
started this session was whether there was an Alt+Tab at all. The honest
answer was "sort of", and the follow-up was to build the real one, with
the taskbar's live previews in it.

![The switcher over a Glyphs window: four live thumbnails (Glyphs, Clock with its hands moving, Calc highlighted, and the minimized Speech window), titles under each](assets/2026-11-04-option-tab/switcher.png)

## Which key?

Alt+Tab is the obvious chord, and in a browser it is the wrong one: Windows
and Linux take it before the page ever sees a keydown. On a Mac, though,
Option+Tab reaches the page. macOS uses ⌘Tab, and Chrome doesn't claim
Option+Tab. So the Mac gets Option+Tab, and every platform gets ⌘/Ctrl+`,
which used to be the blind cycle. Shift reverses either one, Escape lets go
without switching, and releasing the held key switches.

The matching lives in a small pure module (`shell/window-switcher-model.ts`)
so `bun test` can cover it. One detail: the backquote is matched by
`code === "Backquote"`, not by `key`. Shift+` reads `~` on a US layout and
something else on many others, but the physical key is the same.

## Hearing a key-up that started before you did

"Release to switch" sounds trivial: listen for the Option key-up. Yore's
keyboard broker (`sdk/platform/ui-keyboard.ts`) doesn't hand out loose
events, though. It routes **key sequences**. When a key goes down, each
registration's factory is asked for a route, and that key's repeats and its
key-up go to the routes created at its down, and only those.

That matters here. The Option press began *before* Tab opened the switcher,
so a handler pushed when the panel opened would never see Option come up:
the key-up belongs to the routes that existed when Option went down. The fix
is to register once, at boot. One `pushRoute` registration makes a route for
every key sequence. Almost every route does nothing. The one created for
Option's press is still alive when Option comes up, and that key-up is the
commit.

The same registration settles the other fight: who gets Tab. The focused
widget's Tab traversal lives in one *semantic*-tier registration. Tiers are
consulted transient, then semantic, then global, so the switcher registers
in the **transient** tier and sees Option+Tab before a focused text field or
code editor can treat it as "next field". Menus and dialogs opened later
still push above it. Plain Tab and Shift+Tab are untouched, since the
switcher only claims Tab while Option is held.

If the page loses focus mid-switch (you ⌘Tab away from the browser), the
host cancels live sequences, so the route's `cancel()` closes the panel
without switching. A release that will never arrive can't strand it open.

## Order, and the panel

The window system already kept an active stack: the order windows were last
activated, which `focusPrevious()` walks when you minimize something. The
switcher reads it through a new `recentWindows()`: the active stack, most
recent first, then everything not on it (minimized windows leave the stack)
by z-order. The list is filtered by the same rule the taskbar uses for its
buttons, so the two can't disagree about which windows exist.

The panel is a full-screen, click-through `Surface` that centres one row of
tiles, wrapping to more rows when the screen runs out of width. Each tile is
a `Canvas` given to `mirrorWindowOnCanvas`, the exact call the taskbar hover
preview makes, so the thumbnails are live: Clock's second hand moves inside
its tile. A minimized window is drawn only while the panel holds its mirror,
and every mirror is released when the panel closes.

![Ten windows: the row wraps to a second line, with Yore Computer (Filer) highlighted](assets/2026-11-04-option-tab/switcher-wrapped.png)

## Blank tiles, then a crash screen

The first real run showed the panel with four empty grey boxes. That looked
like a mirroring bug. It wasn't. `previewCaptureEnabled()` was `false`
because the test browser didn't have Chrome's html-in-canvas feature. A
stock headless Chromium can't mirror a window at all, and the taskbar's
hover previews are blank in it too. Relaunching with
`--enable-features=CanvasDrawElement` fixed the test, not the code.

The relaunch then showed the real bug, as a blue screen:

![Yore's crash screen: "Canvas: surface is not mounted", thrown from mirrorWindowOnCanvas inside the switcher's buildPanel](assets/2026-11-04-option-tab/bsod.png)

The panel was building each tile and mirroring its window right away,
*before* opening the Surface. A mirror needs its canvas mounted. The
taskbar preview had always opened its popover first and mirrored after,
and that ordering wasn't written down anywhere except in the code that
happened to get it right. Now the tiles are built as blank boxes, the panel
opens, and then each mirror starts and sizes its canvas to the window's
shape. Because the throw happened inside a keyboard route, it took the
whole desktop down, so getting the order right matters more than it looks.

## Two edge cases you only find by asking

Everything passed: release, Escape, a quick tap, Shift restoring a
minimized window, ⌘`, a focused text field left untouched, and the Skia
renderer drawing the same panel. A review pass then raised two cases. Both
reproduced the first time they were tried.

**From the bare desktop.** Clicking the desktop clears the active window but
leaves the recency stack alone. The first press always skipped to the
*second* entry ("the one before the current one"), so from the desktop a
tap went to the second most recent window. Now `firstIndex` takes whether
the first window is actually active, and starts at 0 when it isn't.

**A resting mouse.** The panel opens in the middle of the screen, which is
where a pointer often sits. The browser reports the pointer under the newly
laid-out panel, the tile under it took the highlight, and releasing Option
switched to whatever the mouse happened to be resting on. Now the first
pointer report over the panel only records where the pointer is. A tile is
picked only once the pointer actually moves.

![The same panel under the Skia renderer, drawn from the same widgets](assets/2026-11-04-option-tab/switcher-skia.png)

## What I'd tell the next person

- **In a sequence-routed keyboard, "listen for the key-up" means "already be
  listening when the key went down".** Anything triggered by a held modifier
  needs a registration that existed before the modifier was pressed.
- **Before you debug a blank render, ask whether the environment can draw it
  at all.** One boolean (`previewCaptureEnabled()`) separated "broken" from
  "headless".
- **Copy the order of an existing caller, not just its calls.** Mount, then
  mirror. The taskbar preview had it right, and nothing said so.
- **Probe the cases a review raises before arguing with them.** Both took
  one command each to reproduce, and both would have shipped.
