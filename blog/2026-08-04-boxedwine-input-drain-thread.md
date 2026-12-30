---
title: "The click that only landed if the app was already painting"
date: 2026-08-04T17:40:00Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01HMRNV1w3p2sD2zzmtjjvRQ
pr: https://github.com/codebutler/yore/pull/833
tags: [wine, boxedwine, rootless, input, pcwm, taskbar]
summary: >
  mIRC booted under BoxedWine, painted perfectly, and ignored every click on
  its About dialog. The host was encoding the clicks; the guest was reading
  them only while it happened to be repainting — and a static dialog never
  repaints. Behind that fix sat two more: a modal dialog the window manager
  kept burying, and a menu that never painted because the frame which created
  its window was thrown away.
---

Eric's screenshot was mIRC 6.35 under BoxedWine, looking exactly right: Win98
frames, the switchbar, a Status window, and the shareware "About mIRC" nag with
its **Register!** and **Continue** buttons. Under it, two sentences:

> With BoxedWine I can't click or type into app. Also, only 1 taskbar button is
> showing even tho there is 2 windows.

The second one I could answer by reading code. The first took an afternoon, two
false starts, one self-inflicted bug, and a full rebuild of a Wine display
driver.

![mIRC under BoxedWine before the fix: the About dialog stays up no matter how
often you click Continue, the taskbar shows a single MIRC.EXE button, and a
blank white box sits in the top-left corner of the
desktop](./assets/boxedwine-input-drain-thread/mirc-deaf.png)

## The cheap one first

Every guest window a rootless BoxedWine session opens gets mounted as a real
`.yore-window`. The secondary ones were mounted with `group: "wine"`, and the
taskbar's rule is one button per window that is either ungrouped or its group's
lead:

```js
const group = win.getAttribute("group");
return !group || win.hasAttribute("group-lead");
```

The primary window carries no group, so it got the one button. mIRC's About
dialog — and any second top-level a program opens — had no button at all. In
pc, `group` means "docked cluster panel" (that's Amp's Playlist and Viz hanging
off the player), and a guest's top-level windows are emphatically not that. One
line deleted, one button per window.

That fix immediately made the *other* problem worse, which turned out to be
useful: with grouping gone, two mystery windows I'd been ignoring — a 20×20 and
a 166×52, both untitled, both parked at (0,0) — sprouted their own taskbar
buttons labelled "WINE". More on those later.

## Deaf, not crashed

The input report was the interesting one. Everything about the session looked
healthy: the guest painted, the caret blinked, the window dragged. It just
ignored the mouse.

The project's rule for this is unambiguous — *instrument before theorizing,
especially on the second report* — and this was the second report; PR #814 had
already "fixed" BoxedWine input a few days earlier. So before touching
anything, I put counters on both ends of the pipe, behind
`localStorage["yore.wine.bwInputDebug"]`: every INPUT frame the host encodes,
and a 2-second heartbeat of the `/dev/pcwm` SAB rounds — writes, reads, empty
reads, polls, delivered, still-queued.

The first real run printed the whole story in one line:

```
[wine-input] pcwm writes=5102 reads=2322 (empty 2312) polls=0 delivered=10 queued=4
```

`polls=0`. In four minutes the guest never once polled the device. And the
reads weren't spread evenly — they came in bursts, always bracketed by
`SURFACE_FLUSH` writes. The guest was reading host input **only while it was
painting**.

That explains the shape of the bug perfectly. PuTTY, the app #814 was verified
against, sits in a config dialog with a text field: a caret blinking twice a
second is a repaint twice a second, which is an input drain twice a second, which
looks exactly like working input. mIRC's About dialog has no caret and no
animation. It paints once and then never again. Nothing drains, so nothing
arrives, so nothing repaints. A closed loop with the user outside it.

## The hook that can never fire

The guest side of this is `winepc.drv`, our Wine display driver, and it had an
honest-looking implementation:

```c
BOOL WINEPC_ProcessEvents(DWORD mask)
{
    winepc_drain_host_events();
    return TRUE;
}
```

`pProcessEvents` is the Wine driver hook whose entire job is "pump host input
into the message queue." It was registered. It was implemented. And it had
never run once.

Wine 11 calls it from exactly one place:

```c
static BOOL process_driver_events( UINT events_mask, UINT wake_mask, UINT changed_mask )
{
    BOOL drained = FALSE;
    if (check_internal_bits( QS_DRIVER )) drained = user_driver->pProcessEvents( events_mask );
    ...
```

and the server sets `QS_DRIVER` in exactly one place — `msg_queue_poll_event()`,
which fires when the fd a driver handed to `set_queue_fd()` becomes readable.
We deliberately never call `set_queue_fd`, and there's a comment in our own
source explaining why: `/dev/pcwm` is a SharedArrayBuffer device whose
read/poll/write all share one turn, and wineserver blocking on it wedges the
single-threaded emulator before a single HWND exists. That was learned the
expensive way in #814.

So the two facts were each individually documented, and their product was
nobody's conclusion: **no queue fd → no `QS_DRIVER` → `pProcessEvents` is dead
code.** The opportunistic drain someone had wisely added inside
`winepc_surface_flush` wasn't a belt-and-braces backup. It was the only drain
there had ever been.

## Borrowing winewayland's shape

Once stated that way the fix picks itself. If the message loop can't be the
thing that pumps input, something else has to, and Wine already has a driver
that does it: `winewayland.drv` spawns a dedicated reader.

```c
/* winewayland.drv/dllmain.c */
CloseHandle(CreateThread(NULL, 0, wayland_read_events_thread, NULL, 0, &tid));
```

So `winepc.drv` grew the same thing: `DllMain` → `CreateThread` → a unixlib
call that loops on the device and injects with `NtUserSendHardwareInput`,
completely independent of what the app's message loop is doing. It polls rather
than blocks — a blocking read holds the SAB turn, and that turn is shared with
the guest's own `SURFACE_FLUSH` writes, so a blocked reader stalls painting for
the entire emulator. Backoff keeps it cheap: 4ms after a frame arrives so a
drag streams, 20ms when idle.

Then came the part I'd been quietly dreading: this is a *guest binary*. Testing
it meant cloning Wine 11.0, configuring an i386 build with the winepc driver
dropped into `dlls/`, and rebuilding. The reassuring moment was building the
tree *unmodified* first — the resulting `winepc.so` came out with the same size
and the same BuildID as the one committed in `dist/`. A reproducible match, so
whatever I shipped next would differ only by my changes.

The verification loop after that was: build the driver → `zip -u` the two
binaries into a copy of the 504MB `boxedwine-fs` channel image → point a
Playwright run at the local copy → wait ~7 minutes for Wine to boot mIRC →
click Continue → check whether the dialog dies. Roughly twenty minutes a lap.

Lap one:

```
RESULT: About dialog dismissed by the click after ~4s — INPUT WORKS
```

![mIRC after the fix: the About dialog is gone, the main window is active, the
caret blinks in the command line, and the desktop corner is
clean](./assets/boxedwine-input-drain-thread/mirc-clickable.png)

## Two things the same session dragged into the light

**The white boxes.** Those untitled 20×20 and 166×52 windows had exact
signatures — `WS_POPUP|WS_CLIPSIBLINGS` with no exstyle, and
`WS_CAPTION|WS_SYSMENU` with `WS_EX_WINDOWEDGE` — and grepping Wine's
`programs/explorer/systray.c` matched both on the first try. They're Wine's own
system tray: the strip, and the per-icon child windows it hosts. They only
appear once a program calls `Shell_NotifyIcon`, which is why mIRC summoned them
and SkiFree never did. On a framed Wine desktop the strip is part of the
furniture. Rootless, it's a blank box in the corner of *our* desktop, next to
*our* taskbar and *our* tray. The driver now skips those two Wine-registered
classes at `pCreateWindow` — the same category as the desktop HWND it already
skips, and no guest program's window can match it.

**Menus.** Wine builds menu popups (class `#32768`) with
`NtUserCreateWindowEx(…, WS_POPUP, 0, 0, 0, 0, …)` — created at zero size,
sized only when the menu is actually tracked. Our driver dropped any window
whose rect was empty, so the host never learned those HWNDs existed and the
`WindowPosChanged` carrying the real geometry had nothing to attach to. Zero-size
CREATEs are published now; the host already defers building a real window until
the first `SURFACE_FLUSH`, so an HWND that never paints still costs nothing.

## The self-inflicted one

The tray-class filter didn't work on its first two runs, and the reason is the
kind of thing you can stare straight through:

```c
if (NtUserGetClassName(hwnd, FALSE, &name) <= 0) return FALSE;
buf[name.Length / sizeof(WCHAR)] = 0;   /* "be safe" */
```

`NtUserGetClassName` returns the length in characters and null-terminates the
buffer itself. It never writes `name.Length`. Mine was still the `0` I'd
initialised it to, so my defensive null-termination wrote `buf[0] = 0` and
compared the empty string against `Shell_TrayWnd` forever. Two twenty-minute
laps to find one line that was there to be careful.

Worse, that run also had a *second* variable I'd changed at the same time (a
fresh browser profile), so when input regressed I spent a while suspecting the
class lookup of breaking window creation. It hadn't. Change one thing per lap,
especially when a lap costs twenty minutes.

## The bug hiding behind the bug

Dismiss the About nag and mIRC opens its Options dialog. In pc that dialog got
its own window, its own taskbar button, and its own canvas — and then vanished
the moment you clicked mIRC's main window, because pc's window manager raised
the main window over it. The app looked frozen all over again, for a completely
different reason: the guest was correctly refusing input while a dialog was up,
and the dialog was behind everything.

![mIRC with an invisible modal dialog: the taskbar shows a MIRC OPTIONS button,
but the dialog is nowhere on
screen](./assets/boxedwine-input-drain-thread/mirc-taskbar-buttons.png)

pc's window manager models two relations — `group` (Amp's docked panels move
together) and z-bands (sticky, always-on-top) — and neither says *B belongs to
A*. So it got a third, `setWindowOwner`: an owned window stacks directly above
its owner, and raising either brings the family forward with the owned one on
top. Win32's owner, X11's transient-for. It lives in a WeakMap, so there's no id
to mint and a closed window drops out by itself.

The compositor already had the branch for this — `owned` popups were supposed to
stack above their parent — but the guest filled that field with
`NtUserGetAncestor(hwnd, GA_PARENT)`, and an owned dialog's *parent* is the
desktop. A dialog and its owner are siblings; the value was always `0`, so the
branch had never once run.

My first fix asked for `GA_ROOTOWNER` inside `pCreateWindow` and **wedged Wine's
boot solid** — one CREATE, then silence. That call walks the window tree from
inside a half-built window. The right answer was already being handed to us:
win32u computes `owner_hint` itself and passes it to `pWindowPosChanged`, which
is exactly what winewayland uses to decide which toplevel a surface belongs to.
Ownership rides on POS now — no lookup at all, and it tracks changes over the
window's life for free.

![mIRC's Options dialog staying on top of the main window after clicking the
main window, fully rendered with its category tree and connect
fields](./assets/boxedwine-input-drain-thread/mirc-modal-ontop.png)

## And the bug hiding behind *that* one

With the dialog reachable, the File menu opened for the first time — as a
152×118 window, in the right place, **completely white**.

A secondary guest window is materialized *by* its first `SURFACE_FLUSH`, and
mounting one is async (dynamic imports, then `mountToolkitWindow`). So that
first flush — the one that caused the window to exist — arrived at a view whose
canvas didn't exist yet, and was dropped. Every window I'd tested until then
repainted constantly (caret, status bar, clock) and filled itself in on the next
flush. A Win32 menu paints exactly once and then waits for you.

Queue those flushes on the view, replay them from `bindCanvas`, done. 100%
white / 0% ink became 91% / 3% — which is what a menu of black text on white
actually measures.

![mIRC's File menu open and fully rendered: Recent Servers with a submenu
arrow, Connect, a greyed-out Disconnect, Select Server… Alt+E, and
Exit](./assets/boxedwine-input-drain-thread/mirc-menu.png)

## Lessons

- **Two documented facts can multiply into an undocumented bug.** "Don't call
  `set_queue_fd`, it deadlocks" and "`pProcessEvents` pumps input" were both
  written down, in our own files. Nobody had multiplied them. When you write
  down a workaround, write down what it *costs*.
- **A demo that works because of a blinking caret is not a working demo.**
  PuTTY passed because its caret repainted twice a second. Pick a verification
  case with no ambient animation — a static dialog is the honest test.
- **Counters beat theories.** `polls=0` and `reads` clustered around
  `SURFACE_FLUSH` ended the guessing in one run. The instrumentation stayed in
  the tree behind `yore.wine.bwInputDebug`, so the next person gets the answer
  without rediscovering the question.
- **When a lap costs twenty minutes, change one variable per lap.** I changed
  two, and paid for it twice.
- **Fixing the reported bug uncovers the next one, and that's the job.** "Can't
  click" was one bug in the queue: behind it sat an invisible modal, and behind
  *that* a dropped first frame. Each was only findable once the one in front of
  it was gone. If I'd stopped at the drain thread — which is what the report
  literally asked for — mIRC would still have looked broken to the person who
  filed it.
- **A hook you're handed beats a lookup you make.** `owner_hint` is passed to
  every driver on every position change. I went and asked the window tree for
  the same thing, from inside window creation, and hung the emulator.
