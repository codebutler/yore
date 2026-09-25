---
title: "Catching Wine up with upstream: a merge that dropped the patches it claimed to keep"
date: 2026-09-25T14:28:37Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_013tn6DLjMJYcURNuHr9gygj
pr: https://github.com/codebutler/pc/pull/1167
tags: [wine, wasm, win32, emulation, networking, vendoring]
summary: >
  Re-vendoring wine-assembly onto six weeks of upstream meant a new compiler,
  a new renderer and a new network stack. The hard part wasn't the new code:
  it was working out which of our old fixes had silently vanished, then
  finding the caption, keyboard and dialog bugs that only real programs show.
---

The request sounded simple: update pc's vendored copy of wine-assembly, the
x86 + Win32 interpreter written in WebAssembly Text that runs PuTTY, mIRC,
Notepad and Comic Chat on the Yore desktop. List what changed, and list which
of our patches were no longer needed.

The upstream log answered the first question at once: "a lot". Since our
last sync the project had grown its own WAT compiler (WATX, with `include`
manifests and region-symbolic memory operands), a pixel-level `Surface`
abstraction under the renderer, a virtual-LAN Winsock that carries sockets as
framed messages between browser tabs, and hundreds of Win32 fixes. The second
question took most of the day, and its honest answer was stranger than I
expected.

## The patches that weren't there

pc doesn't patch the emulator locally. Generic fixes go to Eric's fork,
`codebutler/wine-assembly`, and pc vendors an exact fork commit. The fork's
`SOURCE.md` listed what it carried on top of upstream: IMM stubs, a Borland
bring-up for mIRC, `SetKeyboardState`, a menu bar that switches menus when
you slide across it, drive hopping in the Open dialog, and so on.

Several of those weren't in the fork at all. An earlier sync had taken
upstream's tree wholesale and quietly lost them, while the provenance notes
still described them. Grepping for marker strings would have "confirmed" some
of them, as it had before; this project's own rules warn that marker-grepping
reported "already upstream" twice while being wrong. So I checked behaviour
instead: build the candidate, run the program in the fork's headless runner,
and look at the PNG.

That sorted everything into three piles:

- **Upstream already does it**: OLE structured storage, `EnumPrinters`,
  `IsBadReadPtr`, `WSAStartup` version negotiation, map modes, the status bar
  control, the prebuilt-wasm loader, the Edit-menu enable. These patches are
  simply not needed any more.
- **Lost, and still needed**: the CBT hook firing for system classes (MFC
  asserts without it), never returning a NULL previous wndproc, dialog-class
  window-extra bytes past `DLGWINDOWEXTRA` (PuTTY's Open button did nothing
  without it), a 512-entry icon table (mIRC ran out at 32), the IMM entry
  points, the menu-bar slide, drive hopping.
- **Needed, but in a new shape**: sockets.

The merge itself was mechanical: fork `main` as the first parent, upstream's
tree as the result (`-s ours` in the other direction), then each needed fix
re-landed as its own commit against the new code, each checked in the runner.

## Sockets, the second time around

pc used to give Wine the internet by overriding a set of `sock_*` host
imports: every `connect`, `send` and `recv` went through a SharedArrayBuffer
to a servicer on the main thread, which spoke Wisp. Upstream had since
replaced that surface. Its Winsock now lives entirely in WAT, and connections
between processes travel as `vln/1` frames on a "wire":

```
+0 magic 'VLN1'  +4 type  +8 src_ip  +12 src_port
+16 dst_ip       +20 dst_port        +24 payload length   (then ≤4096 bytes)
types: 1 SYN, 2 SYNACK, 3 DATA, 4 FIN, 5 RST
```

Rather than fight that, I chose to add one small, generic hook to the fork:
an optional **uplink**. The host may claim addresses outside the room
(`net_uplink_routes`) and resolve names (`net_uplink_resolve`), and a
connection to a claimed address is an ordinary vln/1 stream on the same wire.
pc's side is `worker/uplink.ts`. It gives every resolved name a synthetic
address in 198.18.0.0/15 and remembers the name. It turns a guest's SYN into
"open `name:port`" for the shell, which connects through Yore's vnet/Wisp
seam, and sends the shell's bytes back as DATA frames. About 250 lines,
pure, bun-tested, and the old SAB socket bridge for Wine went away.

Writing the probe for it turned up two small upstream bugs. `gethostbyname`
treated its result as signed, so any address at 128.0.0.0 or above counted
as "not found". And `WSAIsBlocking` had a handler but no API table entry, so
a program that imported it trapped. The probe also uncovered a gap: most of
the Winsock 2 database surface was missing (`getaddrinfo`, `inet_pton`,
`WSAHtonl`, `gethostbyaddr`). A missing entry point traps rather than
failing, so each one kills a program on sight. I added them all.

The proof is an old e2e: a mingw-built `httpget.exe` that does a blocking
`gethostbyname` + `connect` + `recv` to example.com from inside Wine. It
printed `HTTP/1.1 200 OK` and 974 bytes of "Example Domain", through the
guest's own Winsock, the new uplink, lwIP and a Wisp relay.

## A compositor that had to learn to hold a brush differently

pc doesn't let Wine paint one big desktop canvas. Each guest top-level window
becomes its own Yore window, so pc replaces the renderer's `_repaintOnce` with
its own `compose()`. The new renderer no longer draws with `ctx.drawImage`
calls; it draws through `this.surface`, in guest-screen coordinates. The
adaptation was to point `r.surface`/`r.ctx` at each window's transferred
canvas, translate it by the window's crop, and run the same per-window steps
`_repaintOnce` runs: chrome, the canonical back-canvas, the DirectX layer,
and `_compositeChildSurfaces`. That last one is the step whose absence once
made every button, radio and tree disappear from PuTTY. Dropdown menus paint
through the renderer's own `_menuPaintDropdown` into a floating canvas. The
caret XORs in place and blinks on a timer, so `r.ctx` has to be *left*
pointing at the caret's window after each compose.

## The bugs only real programs show

With everything booting, the comparison against main looked great:

![PuTTY on main: the old engine, with no caption and blank chrome](assets/wine-assembly-catches-up/putty-before.png)

![PuTTY on the new engine: active caption, boxed tree buttons, underlined mnemonics](assets/wine-assembly-catches-up/putty-after.png)

The tree now has boxed ⊟ buttons and the caption is active, but that took
work. The first render had an "F" beside every tree node and a grey,
inactive caption. Real Windows 98 settles that argument, so I booted PuTTY
in v86:

![PuTTY on a real Windows 98 under v86](assets/wine-assembly-catches-up/putty-win98.png)

**The "F".** comctl32 frames a tree's expand button in a flat
`COLOR_BTNSHADOW` line. The WAT drew a *sunken edge* on a white box instead.
Its light bottom and right strokes vanish into the white, leaving the dark
top and left edges plus the minus bar: an F.

**The inactive caption.** This one took three wrong turns, and it's the
most instructive part of the day. PuTTY never calls ShowWindow or
SetActiveWindow on its configuration box. It shows the box by sending
`WM_SETREDRAW(TRUE)`, and it activates it by calling SetFocus on a control
from `WM_INITDIALOG`. I first blamed the host's `foreground_window`, which
forgets a hidden window. That is arguably wrong, but fixing it changed
nothing: the PNG came out byte-identical. Then my debug logging lied to me:
the runner buffers `log_i32` lines, so they printed *after* the host calls
they preceded, and for a while it looked as if the frame repaint never ran
at all. Tracing `DispatchMessageA` settled it. The `WM_NCPAINT` did reach the
dialog, and the dialog's default procedure returned 0 without painting. So
the caption stayed exactly as it was first drawn, while the dialog was still
hidden and inactive. DefDlgProc now hands `WM_NCPAINT` to DefWindowProc.

The same investigation found two relatives. `DialogBox` shows its dialog
after `WM_INITDIALOG`, and on Windows that ShowWindow activates it. We showed
it but never activated it, so mIRC's About box and Comic Chat's nickname
prompt drew inactive over an active owner. And the modal pump painted
non-client areas only for the dialog itself, to skip child controls. So the
owner never repainted the caption it had just lost. Both are fixed
generically, and mIRC now looks like Windows:

![mIRC on main: blank toolbar, no tree, About box pushed off-screen](assets/wine-assembly-catches-up/mirc-before.png)

![mIRC on the new engine: toolbar icons, tree bar, an active About box over an inactive frame](assets/wine-assembly-catches-up/mirc-after.png)

**Every key three times.** With the uplink working, PuTTY could telnet to
Yore's own BusyBox shell at 10.0.2.1:

![PuTTY connected by telnet to Yore's BusyBox shell](assets/wine-assembly-catches-up/putty-telnet.png)

Typing `echo hello` produced `eeecccchhhooo`. Notepad typed fine. I switched
off the shell's keypress forwarding behind a temporary flag and got
`eecchhoo`, so two copies came from the key-down alone. Guessing more wasn't
going to help, so I turned on the runtime's own API tracing inside the
worker. Worker console output doesn't reach the page, so I smuggled the
lines out through the registry-write message. One key, three sends:

```
DispatchMessageA   (WM_KEYDOWN)  → ToAsciiEx(0x45, scan 0x0012) → send 1
DispatchMessageA   (WM_CHAR)                                    → send 1
DispatchMessageA   (WM_KEYUP)    → ToAsciiEx(0x45, scan 0x8012) → send 1
```

PuTTY translates keys itself, running both WM_KEYDOWN and WM_KEYUP through
`ToAsciiEx`. The scan code's high bit says "released", and a released key
translates to nothing, but ours returned the letter again. And PuTTY never
calls TranslateMessage, so on Windows it never receives a WM_CHAR at all.
The browser host, however, hands every typed character over as its own
WM_CHAR. The fixes: `ToAsciiEx` now honours the release bit and knows the
whole US layout (Shift, Caps Lock, Ctrl codes, punctuation, keypad), because
PuTTY now depends on it for every character. And the host's WM_CHAR is
delivered only to a thread that has called TranslateMessage, or to a
dialog's controls, which IsDialogMessage translates for.

That left Shift. `echo Hi!` came out as `echo hi1`, because `ToAsciiEx`
reads the key state PuTTY gets from `GetKeyboardState`, which the host
answered from the *live* keyboard. By the time the emulated loop reached
the H, the browser had long since released Shift. Win32's key state is
synchronized with the message queue, and the engine already stamped
`keybd_event`'s events with a snapshot; browser keys now carry one too, and
an empty poll no longer forgets it. (One wrong turn: agent-browser's
`press Shift+H` sends no Shift event at all, only H with `shiftKey` set. So
the pc shell now also forwards each event's modifier flags, which a real
user pressing Shift before focusing the window needs as well.)

## mIRC, and the connect that never completed

With PuTTY talking, the obvious next test was mIRC against Yore's Buzz IRC
bridge at `irc.buzz.internal:6667`. Pressing Connect killed it on the spot
with an "unimplemented Windows function: `<ord>`". mIRC imports WSOCK32 by
ordinal, and 102, 103 and 108 (`WSAAsyncGetHostByAddr`,
`WSAAsyncGetHostByName`, `WSACancelAsyncRequest`) weren't mapped. Worse,
they didn't exist at all. Winsock 1.1's asynchronous resolver posts its
answer to a window as `MAKELONG(length, error)`. Since our resolution
never waits, the request completes during the call and the message
follows through the queue.

That got it to "Connecting to irc.buzz.internal (6667)", where it sat
forever, even though the Buzz bridge happily greeted the same connection
opened straight from the page. Counting the engine's calls to the wire's
`peek` settled it: zero, while mIRC idled. Frames become WSAAsyncSelect
notifications only when the wire is drained, and only GetMessage's fetch
drained it. mIRC idles in places that don't drain it. It connects with its
modal About box still up, which puts it in the DialogBox pump, and it
parks in GetMessage with no timer, where `has_pending_message` decides
whether to wake it. PuTTY had hidden this all along because its own timers
keep re-running GetMessage. Draining the wire in every message wait fixed
it:

![mIRC connected to the Buzz IRC bridge: welcome, MOTD and its channel Favorites](assets/wine-assembly-catches-up/mirc-buzz.png)

## An About box, held up to the real thing

With mIRC connected, two smaller things stood out. The taskbar button said
`MIRC.EXE`, and the About box had a white slab behind its logo that matched
nothing around it.

The taskbar was pc's fault. In native mode, where the guest draws its own
Win98 caption, the shell threw every `WM_SETTEXT` away. It reasoned that
nothing visible showed the title, but the task button reads it. One line.

The About box took longer, because guessing what it *should* look like is
how the last round of PuTTY fixes went wrong. The fork carries a tool that
boots real Windows 98 under v86 and screenshots a program there, so mIRC
went onto a virtual CD and got photographed next to our render:

![mIRC's About box on real Windows 98 (left) and in the emulator after the fixes (right)](assets/wine-assembly-catches-up/mirc-about-win98.png)

The reference answered the question outright. Real Win98 doesn't show a grey
dialog with a white box. The whole body is white, with a grey footer under
an etched line. The logo text is coloured, and there are two blue links our
render didn't have at all. Four separate gaps, each generic:

- **Dialogs never saw `WM_ERASEBKGND`.** mIRC's DlgProc paints its own face:
  white, an etched edge, a grey footer. Our dialog pumps filled
  `COLOR_BTNFACE` directly, so the message never reached it. The pumps now
  send it, and `DefDlgProc` also honours `WM_CTLCOLORDLG` when a DlgProc
  declines. Statics ask their parent through `WM_CTLCOLORSTATIC`. None of
  the `WM_CTLCOLOR*` family existed before.
- **`LoadImage(..., LR_CREATEDIBSECTION)` ignored the flag for resources.**
  mIRC loads its logo that way and recolours it through `bmBits`; we handed
  back a device-dependent bitmap with no bits, so the text stayed black.
- **`WM_GETFONT` on a dialog returned NULL.** mIRC derives an underlined link
  font from the dialog's font. It got nothing from `GetObject(NULL)`, gave
  up, and drew no links.
- **The stock GUI font described itself wrongly.** `GetObject` on
  `DEFAULT_GUI_FONT` said "Tahoma", height 11. A ten-line probe on the same
  Win98 VM read back `lfHeight=-11 lfWeight=400 face=MS Sans Serif`: a
  character height, not a cell height. Cloning our version produced a face
  two pixels shorter than the dialog's own, clipping the links' ascenders.
  An existing test had pinned the wrong value; it now cites the probe.

The links still lack their underline, because created fonts ignore
`lfUnderline`. That one is listed below instead of patched around. The icon
was wrong too at first. It comes up again further down.

## A tray icon the app threw away first

mIRC also puts an icon in the notification area. The engine already kept
`Shell_NotifyIcon` state and even posted the callback messages. pc just
never showed it, because the renderer's tray is DOM buttons and the engine
runs in a worker. So the worker now posts the icon set to the shell, and the
shell mirrors it into Yore's tray. That needed a raster glyph option on the
tray and a rule that an id like `wine:3:...` belongs to the Wine app. Clicks
go back as `WM_LBUTTONDOWN`/`UP`/`DBLCLK` and `WM_RBUTTONDOWN`/`UP` on the
guest's callback message, with the cursor moved to where the click
happened.

The first attempt showed an empty square. The trace explained it: mIRC
builds the icon, calls `Shell_NotifyIcon(NIM_ADD)`, and `DestroyIcon`s it on
the very next call. That is legal, because the real shell copies the icon.
Rasterising it afterwards drew a dead handle. The copy now happens inside
the `NIM_ADD` itself.

The second attempt showed a black square. mIRC composes the tray icon from
`GetIconInfo`'s two bitmaps, and for a resource icon we returned NULL for
both. It then blitted from nothing, and got a black icon with an all-opaque
mask. `GetIconInfo` now draws real `hbmColor`/`hbmMask` planes, and the
little blue-and-red mIRC glyph sits next to the clock:

![Yore's taskbar tray with mIRC's own notification icon beside the volume and YoreNet icons](assets/wine-assembly-catches-up/mirc-tray.png)

## Three bugs behind one menu

The next ask was the tray icon's right-click menu. Getting to it turned up
three unrelated bugs, one behind the other.

The first was that the About box's Continue button couldn't be clicked at
all. There were two causes. pc listened for the drag's button-up on the
"mouse" family of the global pointer stream. But some `pointerdown` handler
on the page cancels the default, and a cancelled `pointerdown` suppresses the
compatibility `mouseup`. So the guest saw the button go down and never come
up, and a Win32 button acts on `WM_LBUTTONUP`. Separately, the window manager
docked the About window under mIRC's main window. Guest windows share a
group, and group members dock by default, like the Amp cluster. So the box
was painted about 150 pixels below where the guest hit-tested it. The drag
stream now uses pointer events, and non-primary guest windows are
`detached`.

The second: with Continue clickable, mIRC died on the click with
`Maximum call stack size exceeded`. That was not a pc bug, and the unchanged
base crashed the same way. Closing the dialog re-activated mIRC's MDI status
window, and `mdi_client_activate` moved focus to the child frame even though
the child's own input box already had it. mIRC's `EN_KILLFOCUS` handler puts
focus straight back into its input box. That re-activated the child, which
took focus again, and so on until the stack ran out. MDI activation now
leaves focus alone when it is already inside the child.

The third was the tray menu itself. mIRC calls `TrackPopupMenu` at the
cursor, which for a tray icon is on the bottom edge of the screen. Our popup
always put its top-left corner at the point, so the whole menu was below the
screen. USER honours the `TPM_*ALIGN` anchors, flips a popup to the other
side of the point when it would cross an edge, and clamps it on screen. Ours
does that now:

![mIRC's tray menu opening above Yore's taskbar](assets/wine-assembly-catches-up/mirc-tray-menu.png)

## The Options dialog that was only a frame

Picking Options from that menu showed a dialog with its category tree and
its buttons, and a big empty pane between them. The pages turned out to be
built in an unusual way. For each page, mIRC runs a *modal* `DialogBoxParamA`
on a `WS_CHILD` template. The page's DLGPROC, during `WM_INITDIALOG`, walks
the page's controls and re-creates each one on the Options dialog with
`CreateWindowExA`, parented by `GetParent(page)`. Then it ends the page.

`GetParent(page)` returned NULL. Our `DialogBoxParam` always made a
top-level window owned by `hWndParent`, whatever the template said, so every
re-created control got `parent=0` and went nowhere. The trace showed it
plainly: `CreateWindowExA(class="Static", title="Full Name:", …, parent=0)`.
Windows applies CreateWindow's rules here, so a `WS_CHILD` template is a
child of `hWndParent`. `CreateDialogParam` already did that; `DialogBox` now
does too:

![mIRC's Options dialog with the Connect page filled in from Yore's identity](assets/wine-assembly-catches-up/mirc-options.png)

## Icons at the size they were asked for

Back to the About box's logo. mIRC calls
`LoadImage(IMAGE_ICON, 48, 48)`, asks `GetIconInfo` how big the result is,
and `DrawIconEx`s it at that size. Our icon handles remembered only
`{module, resource}`, so every load of a group was the same icon: its first
image, drawn at its own size and clipped. Handles now carry the size they
were loaded at. Drawing picks the group entry nearest that size, preferring
the deeper image among equals, and scales it to fill the box, as
`DrawIconEx` does. `GetIconInfo` reports the loaded size, and `DrawIcon`
draws at `SM_CXICON`, which is what `DI_DEFAULTSIZE` means. Static
controls keep their own placement rule.

![mIRC's About box with its logo at 48 pixels](assets/wine-assembly-catches-up/mirc-about-48.png)

## Scrollbars on the wrong side of the frame

A new report came in right after: scrollbars looked like they sat outside
the box they scroll. They did. Windows lays out a control from the outside
in: client edge, then the scrollbar strips, then the client. Our listbox,
edit, TreeView and ListView each drew their sunken edge around the content
only and put the 16-pixel strip at the window's outer edge beside it. Four
controls, four copies of the same inverted layout. The category list in
mIRC's Options dialog made it obvious. It is an owner-drawn LISTBOX that
mIRC paints to look like a tree, with `LBS_DISABLENOSCROLL`, so its strip
shows even with nothing to scroll.

mIRC's chat window was a different bug that looked like the same one. Its
scrollbar is a separate SCROLLBAR control that mIRC positions itself. That
control drew a sunken border of its own, which made the black rule between
the chat text and the bar. It also ignored `WS_DISABLED`, and it sized its
thumb from the range alone while mIRC was passing `nPage` through
`SetScrollInfo`. And every scrollbar track was flat grey where Win98 draws
a halftone of 3D highlight over the scrollbar colour.

So the edge now goes around the whole window, and the strips sit two pixels
inside it, with hit-tests and thumb drags moved to match. The SCROLLBAR
control is borderless and paints through the same SCROLLINFO painter
window scrollbars use, and all three painters share one cached checkerboard
brush. The 81 fork tests that touch these controls pass and fail exactly as
before; the difference is only in the pictures (before on the left):

![mIRC's Options dialog before and after: scrollbars outside the list frames, then inside them with halftone tracks](assets/wine-assembly-catches-up/scrollbars-before-after.png)

## What's left

Honest gaps, written into `SOURCE.md`. Notepad's edit loses its initial focus
during startup (upstream too), so its caret appears only after a click.
Captions draw in regular weight where Win98's are bold. PuTTY's "Basic
options" header static and the tree's dotted lines are missing. UDP doesn't
leave the virtual LAN. Created fonts ignore `lfUnderline`.
`TrackPopupMenu(TPM_RETURNCMD)` still returns no selection, because there is
no nested menu loop.

## Lessons

- **Provenance notes rot silently.** A list of "patches we carry" is a claim,
  and after a lossy merge it can be false for months. Verify each entry by
  running the program the fix was for, not by grepping.
- **When the host and the emulator disagree about who produces a message,
  trace the dispatches.** Three copies of one key was three different
  producers. One `DispatchMessage`/`ToAsciiEx` trace named all three.
- **Beware buffered debug output.** Two log channels that flush at different
  times will show you an order of events that never happened.
- **A second client is the real test of a network path.** PuTTY's timers
  quietly papered over a wait that never drained the wire; mIRC, which idles
  without one, exposed it at once.
- **Photograph the real thing before fixing a look.** The About box was not
  "grey with a white box that should be grey". It was white with a grey
  footer, and only a real Win98 screenshot said so.
- **When an app throws a handle away, ask who was supposed to copy it.**
  The tray icon died because the shell's copy is implicit on Windows; the
  fix was to take the copy at the same moment Windows does.
- **Trace the arguments, not just the calls.** The blank Options pane was
  one `parent=0` in a `CreateWindowExA` line. Every earlier trace had shown
  the call happening and looked fine.
- **Look for the copy, not the instance.** The scrollbar report named one
  control; the same inverted layout was hand-written in four.
- **A bug can hide behind another bug.** The tray menu took three fixes to
  reach, and each earlier one looked like the whole problem.
- **Choose seams the upstream design already has.** Rebuilding the old
  socket-import bridge on the new code would have fought the virtual LAN.
  One optional hook in it gave pc real internet access with less code than
  before.
