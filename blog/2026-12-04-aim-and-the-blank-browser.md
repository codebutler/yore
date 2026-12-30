---
title: "AIM, a browser it never asked for, and a crash named \"09\""
date: 2026-12-04T21:03:26Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq, paltry-owl (Claude Code session 71e648f7-98c3-40ce-b017-dbd6a914bec6)"
pr: https://github.com/codebutler/yore/pull/2668
tags: [wine, berrry-wine, ole, com, debugging, memory-corruption]
summary: >
  AOL Instant Messenger started crashing after the last upstream merge, with a
  dialog that named the missing Windows function "09". The function was
  IOleObject::Advise on a WebBrowser control AIM had never been able to create
  before, and "09" was a locale string written on top of the crash dialog's own
  placeholder.
---

AOL Instant Messenger used to run on Yore's Wine. Then it started dying a few
seconds after launch with this:

![The Wine crash dialog: "aim.exe stopped: it called a Windows function Yore's Wine doesn't implement yet: 09"](assets/2026-12-04-aim-and-the-blank-browser/before-crash.png)

There is no Windows function called `09`. The request was to pull in the latest
upstream berrry-wine and fix the crash. Both happened, but the interesting part
was that the dialog was wrong twice: about which function was missing, and
about what it was called.

## The crash only happens if you've signed on before

The first surprise was that a fresh profile didn't crash. AIM showed its
"Have a Screen Name?" dialog and sat there. The fork's headless runner agreed:
the same `aim.exe` at the pinned engine commit reached the same dialog and
idled happily.

So the crash needed state. Typing a screen name and password into the real
desktop and pressing Sign On reproduced it: the buddy list painted, and the
"09" dialog appeared on top of it. After that first sign-on AIM remembers the
account and signs on by itself, which is why on a real profile it looks like a
crash *on launch*.

The worker's console has the register dump the dialog points to. Reading it
took a small CDP script, because the guest runs in a module worker and
agent-browser's console only shows the page:

```
=== UNIMPLEMENTED API: 09 ===
  EIP: 0x0143eb30  ESP: 0x074ff80c
    [0x074ff80c] = 0x0143eb46  <- ret addr
```

## Finding the call

The return address had to belong to some DLL, and AIM ships fifty of them. The
log only prints `DllMain at 0x…` for each one, so the module map came from
arithmetic: for each DLL, subtract its entry-point RVA from each logged
`DllMain` address and keep the results that land on a page boundary.
`wndutils.dll` landed at `0x143b000`, which put the return address at RVA
`0x3b46`:

```
12283b3d: ff 75 f0      pushl  -0x10(%ebp)      ; IAdviseSink*
12283b40: 8b 08         movl   (%eax), %ecx
12283b42: 50            pushl  %eax
12283b43: ff 51 4c      calll  *0x4c(%ecx)      ; vtable slot 19
```

The function is `CTickerCtrl::FormatInit`, the news ticker at the top of the
buddy list. Slot 19 of `IOleObject` is `Advise`. Searching AIM's binaries for
the bytes of `CLSID_WebBrowser` found them in `wndutils.dll`, and the ticker
writes a temporary `.htm` file. The ticker hosts Internet Explorer.

That explained "used to work". Upstream berrry-wine added `CLSID_WebBrowser`
for Game Maker, whose Delphi runner puts a `TWebBrowser` on its splash form
and dies with `EOleSysError` if the class can't be created. Upstream wrote
just enough of the control for that: a blank control that you can create,
give a site and size. Everything past that (`DoVerb`, `Advise`, navigation)
was deliberately fail-fast. Before the merge, AIM's `CoCreateInstance` failed
cleanly, the ticker gave up, and AIM ran without it. After the merge AIM got
an object, and the object crashed on the first thing AIM asked of it.

Upstream's latest `main` still has those methods fail-fast, so pulling upstream
couldn't fix this by itself. Reading the rest of the ticker's code showed the
full sequence: `Advise`, then `DoVerb(OLEIVERB_INPLACEACTIVATE)` with the
ticker's window, then `put_Visible`, then `Navigate2` to the temp file.
Eric chose a "real blank browser": implement the OLE container contract
honestly, give the control a real child window, record the URL on navigation,
and render no HTML. The ticker area stays blank, which is true: there is no
HTML engine behind it.

## A test that passed while the app still crashed

The upstream merge and the control were separate jobs, so they ran in
parallel in separate clones of the fork. The merge brought in 1,599
commits and about twenty hand conflicts. The WebBrowser work added an advise
holder that reuses the static OLE handler's own Advise machinery, in-place
activation as a staged guest-callback transaction, `IOleInPlaceObject`, and
`Navigate`/`Navigate2`. Its unit test passed in every section. Re-vendored
into pc, AIM crashed in exactly the same place.

The vtable in guest memory answered why. Slot 19 still pointed at a thunk for
API id 4742, `WebBrowserOleObject_Advise`, and `api_table.json` still said:

```json
{ "id": 4742, "name": "WebBrowserOleObject_Advise", "handler": "ftm_unimplemented" }
```

The work had removed the alias from the generator's list, but the generator
only *adds* missing rows. It never rewrites an existing row's `handler`. The
unit test called `$handle_WebBrowserOleObject_Advise` directly, so it tested
the handler and never the dispatch that a real guest call goes through.
Dropping the thirteen stale aliases fixed it, and the test now also checks the
table.

## The host that never checks its last QI

With `Advise` working, AIM died differently: EIP `0`, and then a host
`TypeError` in the renderer's stop path. The ticker's ATL-style host asks the
control for `IViewObjectEx`, then `IViewObject2`, then `IViewObject`, and sets
a "have a view object" flag after the last query *whether or not it
succeeded*. Then it calls `SetAdvise` through the result, which was null. Real
IE's WebBrowser exposes `IViewObject2`, so the control needed it anyway:
`SetAdvise`/`GetAdvise` holding one sink, `Draw` filling the bounds with the
window colour, `GetExtent` from the extent the control already keeps.

The `TypeError` was pc's fault, and it is the failure mode
`.claude/rules/wine.md` warns about. pc replaces the renderer's `_repaintOnce`
with its own compositor. Upstream's version now records
`selection.displayWindows` on every composite, the renderer stores that on its
current-display record, and `stop()` walks it. pc's replacement never set it,
so the first stop after the merge threw. The replacement now records an empty
list, which is accurate: pc paints per-window views, never the screen canvas.
When pc replaces a vendored entry point, every re-vendor has to recheck what
that entry point now does.

## What "09" was

The ticker fix didn't explain the dialog's name. COM methods don't have
import names; the dispatcher passes a fixed placeholder, `"<ord>"`, at
`STRING_CONSTANTS + 0x1E0` (wasm `0x2E0`), so the dialog should have said
`<ord>`. Something had overwritten it.

Reading those bytes from the worker at the sign-on screen gave:

```
"KERNEL32.#00000409\0d>\0"
```

The 16-byte buffer just before it holds `"KERNEL32.#NNNNN"` for unresolved
ordinal imports, and someone had written `00000409\0` starting at its digits.
`00000409` is US English, and the first guess, `GetKeyboardLayoutNameA`, was
wrong. AIM never imports it. Polling memory from CDP found the moment of the
overwrite but at the wrong place, because a poll only lands between worker
tasks.

The engine already had what was needed: a byte watchpoint, which halts a run
slice when a guest address changes. pc's host loop just carries on after such
a halt. So the probe armed the watchpoint on the guest address that maps to
wasm `0x2DF` and put a CDP conditional breakpoint in `host.js`'s run loop. Its
condition logged `get_dbg_prev_eip()` whenever `get_last_run_halt() === 5`,
then returned false so execution continued. One run gave the writer:

```
WATCHHIT eip=af9f92 prev=af9f61 esp=74ff214 calls=21762
```

`0xaf9f61` is in AIM's own `msvcrt.dll`, the block that calls
`EnumSystemLocalesA(callback, LCID_INSTALLED)` while the C runtime sets up its
locale. And the emulator's handler:

```wat
(local.set $value (i32.const 0x2DA))
(i32.store (local.get $value) (i32.const 0x30303030))
(i32.store offset=4 (local.get $value) (i32.const 0x39303430))
(i32.store8 offset=8 (local.get $value) (i32.const 0))
```

It built its nine-byte string in the five-digit field of the ordinal buffer,
borrowed as scratch. Four bytes ran past the buffer and onto `"<ord>"`, leaving
`"09"`. `EnumSystemCodePagesA` borrowed the same spot for `"1252"`, which
happens to fit. Both hand the string to `$system_string_enum_a`, which copies
it into a fresh guest block anyway, so a compiler-interned literal is all
either one needs. A new test fails on the old code because the handler
changes `STRING_CONSTANTS`, and passes on the new.

## Where it landed

![AIM signed on: the buddy list on the right, AIM's New User Wizard open, no crash dialog](assets/2026-12-04-aim-and-the-blank-browser/after-signed-on.png)

AIM signs on, shows the buddy list and stays up. It now gets far enough to
open its New User Wizard, which the crash always beat to the screen. The
ticker strip under the list even scrolls AIM's own text, the message it
shows when it can't load ticker information.
## The blank buddy list

Most of the buddy list window was still blank grey. Reading the guest's
window tree showed AIM's whole layout was there: the logo banner, the
Online / List Setup tabs, the IM, Chat and Info buttons, the Away Messages
buttons, the ticker and the "Prices delayed" line, every one visible and in
place. The engine's paint state for those controls was odd: each held a
full update rectangle, but none was flagged as owed a `WM_PAINT`, so none
was ever asked to draw.

Small fixtures guessed at the cause and missed. A child created hidden,
invalidated, then shown by `ShowWindow`, `SetWindowPos` or `DeferWindowPos`
painted every time, and so did a fixture copying AIM's exact layout calls.
The measurement that settled it was the same watchpoint trick as before,
armed on the IM button's own byte in the paint-flag table. The flag was set
by AIM's `InvalidateRect` and cleared, with the update rectangle left in
place, inside the thunk marked `0xCACA0006`: the emulator's **modal pump**.

AIM opens its New User Wizard right after sign-on. The wizard is a property
sheet the emulator draws itself, and it waits in that pump. The pump's paint
step took the next dirty window of the thread and painted it only if its
window procedure was one of the emulator's own. AIM's controls have guest
procedures, so their paints were taken and dropped. A real modal loop
dispatches `WM_PAINT` to every window of the thread. The pump already had a
way to call a guest procedure and come back, for posted messages, so the fix
routes `WM_PAINT` through the same continuation. A fork test opens a
`MessageBox` over a freshly invalidated guest child whose `WM_PAINT` closes
the box; on the old engine the run never leaves the box.

![AIM's buddy list with its logo, buddy tree, buttons, AOL banner, ticker and the "Prices delayed" line drawn](assets/2026-12-04-aim-and-the-blank-browser/after-buddy-list.png)

## The last two pieces

Two things were still wrong. AIM's small captions read "Prces de ayed at
east 15 m nutes", and the Online / List Setup tab strip above the list was
blank.

The captions came down to rounding. At 8 and 9 pixels, Liberation Sans
(Arial's stand-in) leaves the stems of i and l unsnapped, about 0.7 pixel
wide, and the hinted glyph box rounded both edges to the nearest pixel:
0.53..1.23 became 1..1. That box has no width, so the glyph had no bitmap at
all, and the rasterizer's dropout control never got a chance to keep the
stem. Arial, Small Fonts and Verdana all lost their i and l below 10 pixels.
When rounding empties an axis the outline still spans, the box now takes
that axis's floor and ceiling. Boxes that were already non-empty keep
exactly the numbers the Win98 captures pin.

The tab strip took a disassembler. `_Oscar_TabCtrl`'s window procedure reads
an object pointer from its window extra bytes and checks a `0x1234` magic
before handling anything; without it, every message, `WM_PAINT` included,
goes to `DefWindowProc`. No call in the trace ever stored that pointer.
`oscarui.dll` doesn't store it directly. It installs a `WH_CALLWNDPROC` hook
around `CreateWindowEx`, and the hook attaches the object when it sees the
new window's `WM_NCCREATE`. The emulator's Win32 `SetWindowsHookExA`
supported `WH_KEYBOARD`, `WH_GETMESSAGE` and `WH_CBT` and returned NULL for
everything else; AIM never checked. Implementing `WH_CALLWNDPROC` properly
meant calling the hook before every message USER sends to a window procedure
on the thread: `SendMessage`, but also the messages `CreateWindowEx`,
`SetWindowPos`, `ShowWindow` and the dialog code send on their own, with
native controls included and a hook free to subclass the window before its
procedure runs. The fork's `docs/messages.md` lists the sends that still
skip the hook, mostly messages the emulator defers into `GetMessage` rather
than sending.

![AIM's buddy list with the Online / List Setup tabs drawn, every control painted and the small captions intact](assets/2026-12-04-aim-and-the-blank-browser/after-tabs.png)

The fork's `main` carries all of it; pc vendors that commit.

## Closing the buddy list

That left the close. Closing the buddy list jumped to EIP `0x3c` from AIM's
`AteWindowDestroy`: a parent window, while handling `WM_DESTROY`, frees the
object behind each of its rich-text children, and the object's vtable was
already garbage. It had been freed once before, by the child's own
`WM_NCDESTROY`.

The order was the emulator's. Its `DestroyWindow` walked the tree depth
first and finished each child, `WM_DESTROY` and `WM_NCDESTROY` and all,
before the parent heard anything. Windows sends `WM_DESTROY` to the window
first and then down through its children while the whole tree still exists,
and only then removes the windows, children first, each after its
`WM_NCDESTROY`. A fixture that logs every window's two messages read
`GgAaBbPp` on the old engine; Windows' order is `PAGBgabp`. With the two
passes split, AIM's buddy-list teardown destroys its own children from
`WM_DESTROY`, as it was written to, and shows its notice.

![AIM's notice after closing the buddy list: it stays signed on in the notification area](assets/2026-12-04-aim-and-the-blank-browser/after-close-notice.png)

Clicking OK then looked like it did nothing, and that one was pc's. The
Wine app keeps its first Yore window for the whole session, moving it onto
whatever guest window is still showing. After the notice closed, AIM had no
visible window left, only a tray icon, so the Yore window kept the notice's
last frame on screen. When the program still has a notification-area icon,
the window now hides until the program shows a window again;
double-clicking the tray icon brings the buddy list back in it. A program
with no icon left keeps its last frame, so it can still be closed.

The New User Wizard had a blank strip down its left side where its picture
belongs. The picture is an `_Oscar_Static` on the page, and the page sizes
it with oscarui's `StaticGetMinimumSize`, which answered 0×0: the control's
window long 0, where it keeps its object, was empty. `_Oscar_Static`
allocates that object in `WM_NCCREATE`. The emulator's dialog-template
loader built a `CREATESTRUCT` for each control and sent `WM_CREATE` with it,
but never `WM_NCCREATE`, in any dialog, not just this one. A fixture with a
control that stores a marker in `WM_NCCREATE` reads it back as 0 in
`WM_CREATE` on the old engine; sending `WM_NCCREATE` first fixed the fixture
and the wizard.

![AIM's New User Wizard with its picture on the left](assets/2026-12-04-aim-and-the-blank-browser/after-wizard.png)

## Three things that drew late or not at all

The notice that appears when you close the buddy list was still missing two
things: its icon never drew, and its "Do not show me this message again" box
appeared only after something repainted it. Reopening the buddy list from
the tray left its tree and buttons blank in the same way. Running the
notice's dialog template from `AimRes.dll` in the fork's own runner showed
both problems, so they were in the engine and not in pc.

The icon was a lookup in the wrong place. An `SS_ICON` control names its
icon by ordinal, and the icon belongs to the module the dialog came from.
The static kept only the ordinal and looked it up when it painted. By then
the DLL's resource context had ended, so the lookup searched the EXE. It
now loads the icon from the dialog's module when it is created, as
`LoadIcon` would, and sizes itself to the icon as USER does. That second
half mattered at once: the Screen Name dialog labels its field with a 101×11
`SS_REALSIZEIMAGE` icon in a 22×21 box, and with only the first half it drew
as a cropped "Scre".

The checkbox was paint order. Its text static sits above it in z-order, is
taller, and overlaps it. Windows paints siblings from the top of the z-order
down, so the checkbox, painted last, ends up on top. The engine painted from
the bottom up, a rule added for Turok 2's video dialog, whose background
bitmap is the last control. Reading Turok's template explained why Turok
looks right on Windows: every control above its background is
`WS_EX_TRANSPARENT`, and USER paints a transparent window after the siblings
below it. Wine's `find_child_to_repaint` does exactly that. The engine now
uses that rule, and the Turok test keeps its case and gains AIM's.

The reopened buddy list was a size. AIM lays out its hidden List Setup page
before the page has any room, and asks for a width of -2. USER treats a
negative size as zero. The engine stored it as an unsigned 16-bit 65534, so
that page's tree became an enormous visible window over the Online tab.

![The Screen Name dialog with its ScreenName label art](assets/2026-12-04-aim-and-the-blank-browser/after-screen-name.png)

## The wrong colours

With its picture back, the wizard showed it in tan and black, where the
bitmap in `AimRes.dll` is blue with coloured faces. The bitmap reached
`CreateDIBitmap` intact, and the same call in a fixture came out blue. The
difference was how AIM draws it: oscore's `ArtworkDrawWithMask` is the
classic transparent blit, `SRCINVERT`, then `SRCAND` with a monochrome mask,
then `SRCINVERT` again. Replaying that sequence in the fork's runner gave
the tan pixel at the last step: black XOR blue came out tan. The raster
kernel has a rule for Win16 sprite strips (JezzBall's) that XORs palette
indexes when the destination colour is in the source's palette. Black was in
the art's palette at index 36, the blue was index 32, and 36 XOR 32 is
index 4, which is tan. The rule now applies to Win16 programs only; a Win32
program's bitmap on a true-colour screen XORs colours. The buddy list's
button icons, drawn the same way, had been black silhouettes for the same
reason.

## One more message

PuTTY's Cancel button had never closed PuTTY, on `main` either. PuTTY 0.60
runs its configuration dialog through its own loop: it reads an "end" flag,
dispatches the message, and breaks if the flag it read was set. Cancel sets
the flag while its `BN_CLICKED` is being dispatched, so the loop only
notices on the next message. On Windows there always is one: a button
releases its mouse capture on button-up, and releasing capture makes USER
queue a mouse move (Wine's `ReleaseCapture` sends a zero-distance mouse
input for exactly this). In the emulator nothing came after the click, and
the loop sat in `GetMessage` for good. A released capture now queues that
move. The first attempt queued it before the button's `BN_CLICKED`, which
the emulator posts where Windows sends it, so it was used up first; queuing
it after the click, where `GetMessage` would return an input message on
Windows, closed PuTTY.

Some honest caveats:

- **The window table shrank.** Upstream now keeps each window's update region
  inline, about 3.3 KB a slot, and at the fork's 4,096 windows the memory map
  can't be placed. The merge sets it to 768. mIRC's Options dialog, the reason
  the fork went past 256, uses 407, and renders the same as the reference
  build from `main`.
- **The browser is blank.** Navigation records the URL and reports
  `READYSTATE_COMPLETE`, and no events fire. A program that waits for
  `DocumentComplete`, or reads the document, will find nothing there.
- **One small visual difference.** In mIRC's Options dialog, the category
  tree's scroll-up arrow is enabled at the top of the list on the new build
  and greyed on `main`. PuTTY's configuration dialog renders identically on
  both.

## Lessons

- **A test that calls the handler directly doesn't test dispatch.** If a
  method is reached through a generated table, the test should check the
  table, or go through the thunk the way a guest call does.
- **When a crash report's text is impossible, find out why before using it.**
  "09" was a second bug, a write past a buffer into emulator memory, hiding
  behind the first.
- **Use the engine's own debug tools from the host.** The watchpoint existed,
  and a CDP conditional breakpoint that logs and returns false turned it into
  a trace without changing a line of vendored code.
- **Measure the real program before writing more fixtures.** Four rounds of
  fixtures modelled the wrong thing; one watchpoint on the right byte named
  the modal pump.
- **Borrowed scratch memory is shared memory.** Hard-coded addresses in
  `STRING_CONSTANTS` were safe only while every borrower stayed inside its own
  bytes.
