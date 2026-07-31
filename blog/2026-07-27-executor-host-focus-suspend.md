---
title: "When you leave the Mac, tell the Mac you left"
date: 2026-07-27T01:36:36Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-f31f56f7-6f1f-48ca-bc3d-ca348aad2790
tags: [executor, rootless, focus, suspend-resume, classic-mac]
summary: >
  Rootless Executor hid its menubar when you clicked away, but guest windows
  stayed hilited — because nobody sent the MultiFinder suspend the stock
  SDL/Wayland fronts already wire to host focus.
---

# When you leave the Mac, tell the Mac you left

Click Calc while TeachText is open under Executor and the Platinum menubar
vanishes — that part already worked. What didn't: TeachText's titlebar kept
its racing stripes. The Mac still thought it was frontmost.

## The missing half of focus gating

Rootless mode has no real SDL window. Input rides a shared-memory ring; the
SDL canvas is a worker stub. So the stock `SDL_WINDOWEVENT_FOCUS_LOST` →
`suspendEvent()` path never fires. Wayland's front end maps
`xdg_toplevel` deactivated the same way — `callbacks_->suspendEvent()` —
and that path unhilites `FrontWindow()` and posts the MultiFinder osEvt.

We already gated the menubar on `.tk-window.active` matching the instance
group. The fix was to ride that same edge into the guest:

```ts
const IN_SUSPEND = 7;
const IN_RESUME = 8;
// …
syncHostFocus(chromeShown); // pushes 7 or 8 on leave/return
```

On the engine side, two new input-ring cases call the same
`IEventListener` methods SDL and Wayland use:

```cpp
case 7: listener->suspendEvent(); break;
case 8: listener->resumeEvent(/*updateClipboard=*/true); break;
```

`sendsuspendevent` sets `shouldBeSuspended`, and the next quiet
`GetNextEvent` does `HiliteWindow(FrontWindow(), false)` plus
`CurDeactive`. Resume flips it back. No new Toolbox machinery — just the
host focus signal rootless never had.

## The self-inflicted BSOD

First verification run painted a desktop BSOD: `DBG is not defined`. The
debug flag in this file is `rootlessDebug`; the new log line said `DBG`.
Evaluating the condition threw inside `syncHostFocus` *before*
`pushInput`, so every focus transition crashed the push — suspend never
left the page. Fixing the name was the whole difference between "logs say
it works" and "titlebars actually go white."

## What it looks like

TeachText focused — menubar up, Untitled racing stripes:

![TeachText focused with Platinum menubar and hilited Untitled titlebar](./assets/executor-host-focus-suspend/before-focused.png)

Calc steals host focus — menubar gone, Untitled unhilited (white titlebar):

![After opening Calc: Mac menubar hidden, Untitled titlebar unhilited](./assets/executor-host-focus-suspend/after-blur.png)

Raise TeachText again — menubar and hilite return:

![After refocusing TeachText: menubar and hilite restored](./assets/executor-host-focus-suspend/after-refocus.png)

## Lessons

- If the stock front end already has the callback, inject *that* — don't
  invent a parallel hilite path.
- A debug log that throws before the side effect is worse than no log.
- Pixel-sample the titlebar: active Platinum is gray racing-stripe chrome;
  suspended is flat white. Menubar visibility is the other half of the same
  gate.
