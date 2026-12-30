---
title: "Catching Wine up with upstream: a merge that dropped the patches it claimed to keep"
date: 2026-09-25T14:28:37Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_013tn6DLjMJYcURNuHr9gygj
pr: https://github.com/codebutler/yore/pull/1167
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

## The second batch: seven reports, one of them a quit

The first PR merged with mIRC looking right in screenshots, and then someone
used it. The next list was all about touching it: the Options dialog didn't
stay above the main window, its tree wouldn't expand, the Sounds page was
drawn off to one side, the MDI windows' title bars did nothing, the Status
window came up blank, the input caret sat above the text, and the tray menu
didn't highlight under the pointer.

Most of these were one missing piece each. Yore's window manager kept an owned
window above its owner, but not once `bringToFront` reordered an
independently stacked group; the worker now sends the guest owner along and
the reorder respects it. The tree expands on `LBN_DBLCLK`, and a browser
`pointerdown` carries no click count, so the renderer applies USER's own
double-click rule: 500 ms, a 4-pixel box, the same window, and `CS_DBLCLKS`,
which every built-in control class reports. The Sounds page was laid out from
`CB_GETDROPPEDCONTROLRECT`, which answered in the wrong coordinate space. The
menu highlight had simply never been wired to pointer moves. The caret was
positioned from the top-level client origin, which misses every intermediate
frame between the window and an edit inside an MDI child.

### A quit disguised as a keystroke

Fixing the caret uncovered something worse. The first character typed into
mIRC appeared, and the second made it quit: `WSACleanup`,
`UnhookWindowsHookEx`, `DdeUninitialize`, all the way down. `GetMessageA` had
returned `0`, which is `WM_QUIT`.

The obvious suspects were the quit flags: some teardown marking the main
window gone. None of them fired. What the trace did show was the register
state at the moment `GetMessage` returned: `EAX=0` and an `ESP` exactly 28
bytes low. Twenty-eight bytes is seven dwords, the exact size of the frame
`keyboard_hook_begin` builds to call mIRC's `WH_KEYBOARD` hook.

So the hook frame was on the stack, but the hook never ran. The first key had
arrived while mIRC was busy; the second arrived while its `GetMessage` was
parked in a blocking wait. When the host wakes a parked `GetMessage` it calls
`resume_message_wait()`, and every host followed that with
`set_eip(returnAddress)`. That was fine until `GetMessage` learned to leave
through a keyboard hook. Now the host was overwriting the hook's entry point
with the caller's return address, so control returned straight to mIRC's pump
over a hook frame nobody would pop, with `EAX` still zero.

The fix was to make the resume behave like any other API dispatch:
`resume_message_wait` sets `EIP` itself, to the return address unless the
handler redirected it, and the four host call sites stop overriding it.

### Title bars inside a window

The MDI complaint was the biggest. Clicking a child's caption buttons did
nothing, and so did dragging its title bar. The renderer only knew about
non-client areas on top-level windows; a press on a child's caption was sent
as a plain `WM_LBUTTONDOWN` to the MDI client underneath, in client
coordinates.

The Win32 answer is that USER hit-tests the child and sends it
`WM_NCLBUTTONDOWN` with the hit code, and `DefWindowProc` runs a move/size
loop on the app's own thread. So the renderer now asks the child's own
`WM_NCHITTEST`. Caption buttons use the same press tracking top-level frames
already had. A caption or border press starts a track whose pointer positions
the next `GetMessage` applies through `SetWindowPos`, so the app sees
`WM_WINDOWPOSCHANGING` and `WM_WINDOWPOSCHANGED` exactly where it would on
Windows.

Moving the window worked on the first try, and left copies of itself all over
the MDI client. `SetWindowPos` on a child invalidated nothing: not the part of
the parent it uncovered, and not the child's new position. With that added,
the drag is clean:

![Before: mIRC's Status window stuck where it was created. After: dragged down and to the right, painted cleanly with no trails](assets/wine-assembly-catches-up/mdi-drag-before-after.png)

Maximize worked but Restore didn't, because nothing had saved the rectangle to
restore to. Minimize made the window vanish permanently. It was being handed
to the host, which only knows how to minimize a top-level window. Implementing
iconic MDI children (a title bar along the bottom of the client) still left
mIRC's window missing, because mIRC never minimizes that way. It calls
`ShowWindow(SW_HIDE)` and then `SetWindowPlacement` with
`SW_SHOWMINNOACTIVE`, `WPF_SETMINPOSITION` and a minimized position of
(-100, -100): it parks the icon off-screen and lists the window in its own
switchbar. Our `SetWindowPlacement` ignored both the show command and the
position. Teaching it, and `GetWindowPlacement`, about MDI children made the
switchbar's restore work.

Two more bugs appeared along the way. The icon parked at (-100, -100) painted
its title bar over the frame's caption, because a child's frame drawing was
never clipped to its parent. After a restore, mIRC's scrollbar was a flat grey
bar that still reported every paint; its retained DC was clipping against the
visible region it had computed while the window was a zero-height icon.
`SetWindowPos` refreshes those clips when a size changes; the MDI placement
code didn't.

### The pane that wasn't blank for the reason it looked

The Status window was grey behind the About box, where real Windows 98 shows
it white. The trace said mIRC's pane got its `WM_PAINT` and declined it. Its
window procedure returns without painting until an internal "window ready"
flag is set, and during startup that flag is still clear.

I built a fix for the wrong cause first. The frame invalidation that reached
the pane came from mIRC itself, and Win32 only carries a parent's
invalidation into its children when the parent lacks `WS_CLIPCHILDREN`, which
this one has. That change was Win32-correct. An A/B test showed it made no
difference, so it went back out. The real cause: the pane is a `STATIC` that
mIRC subclasses, and the modal `DialogBox` pump paints any native control
natively, bypassing the subclass. So the `STATIC` drew its button-face
background over mIRC's pane. The normal `GetMessage` path already delivers
`WM_PAINT` to the subclass. Now the modal pump does too, and the pane stays
white behind the About box, as it does on Windows 98.

### The one that didn't get fixed

Looking at the Options dialog one last time turned up another gap. The Mouse
page shows its labels but none of its edit fields. mIRC finds a page's
controls by calling `GetDlgItem` over a contiguous ID range, and it stops at
the first ID that isn't found. Here ID 379 wasn't found, although it had
been created a moment earlier. The window table has 256 slots, and the Options
dialog keeps every page's cloned controls alive at once. The later controls
were handed an HWND with no slot behind it. Widening that table means moving
a dozen fixed memory regions, so it's written down as a known gap for its own
change rather than squeezed into this one.

## The table that was 256 in thirty-three places

The Mouse page was the first thing picked up after the second batch merged.
My earlier note had called the fix "moving a dozen fixed memory regions". That
turned out to be wrong in an encouraging way: the memory map is no longer
hand-placed. The fork's WATX compiler allocates every region from a declared
size and alignment, and it checks that none overlap. So a bigger table would
simply be allocated somewhere else.

Widening it was where the real problem showed. `$MAX_WINDOWS` was one
constant, but the capacity was written out thirty-three times: once as the
global and once as a literal size on every per-window table (brush, cursor,
icon, owner, z-order, client rect, scroll state, menu, and the rest). Only
two of those tables carried the `(stride 0x18 (count $MAX_WINDOWS))` law that
would catch a mismatch. Three were bitmaps, 32 bytes each, which a byte stride
cannot express at all. Raising the number meant finding every copy by hand,
and the next person to raise it would have had to do the same.

That design was questioned before the first line changed, and the answer was
worth writing down. A fixed table is right: Windows has one too, and here it
is what lets every guest thread's instance read the table without locks over
shared memory. What was wrong was stating the number thirty-three times. So
the compiler learned to take the law as the extent. `(stride 0x10 (count
$MAX_WINDOWS))` with no size now *is* the size, and a new `(bitmap (count
$MAX_WINDOWS))` covers the one-bit-per-window tables. Rewriting every table
that way changed no bytes: at 256 the wasm hashed the same before and after.
Then one line went to 4096.

Two more copies turned up in code rather than declarations. The window-surface
table kept its own `GDI_WINDOW_SURFACE_COUNT` of 256, and a region's owner was
packed into nine bits of a handle word, which caps it at 511 windows. The first
now uses the shared count, and the second has sixteen bits.

The first timing was the useful surprise. mIRC's Options scenario went from
6.6 s to 18.2 s. Every HWND lookup is a linear scan of the table, and the
table was now sixteen times longer. The fix was not a smaller table but a
scan that stops where the used slots stop: a high-water mark in shared
memory, one past the highest slot ever claimed. It only grows, and it is
written under the same lock that claims the slot. That brought the scenario
to 7.8 s, and the rest was real work: the run now creates the 361 windows the
dialog asks for, where the old table stopped at 256. The O(1) fix, the one
Windows uses, is to put the slot in the handle. That is written up as its own
change, because the JS host tells apps apart by HWND range.

A full table used to fail silently, and that is what hid the Mouse bug in the
first place. Now `CreateWindowEx` returns NULL with
`ERROR_NO_MORE_USER_HANDLES` and logs why.

Checking the table turned up two smaller bugs of the same kind. The MDI
restore rectangles lived in an eight-entry list, so a ninth minimized child
forgot where it came from; they are now a per-window table like everything
else. And freeing a window's menu called `heap_free` on `old - 4` for an
allocation that starts at `old - 8`.

The last bug was an old one in the clipping code, and it only became visible
while I was starting on the next piece, the maximized MDI child. A maximized
child sits at (-4,-24), so that its caption falls outside the MDI client. Its
top 22 rows never repainted. The paint calls were all there, and the pixels
were being clipped away. `$dc_clip_to_parent_client` walked up the parent
chain adding window positions but not each framed parent's client offset, so
every control inside a captioned child was clipped against its grandparent
one caption too low. While the child sat at (0,0), that error only pushed the
clip past the bottom, where nobody looks. It now takes the DC's origin and
adds each ancestor's frame.

## A menu bar that could not be edited

With the clip fixed, the maximized child could finally look like Win98. That
takes three things. First, the child's caption and frame sit outside the MDI
client. Second, the frame's title reads "mIRC - [Status: …]". Third, the
child's icon and its Minimize, Restore and Close buttons move into the frame's
menu bar. The first two were geometry and a caption string. The third was a
design question, and the options were put to Eric before anything was built:
paint the icon and buttons as a separate overlay on the bar, or do what Win98
USER does. USER inserts four real items into the frame's HMENU: an
`HBMMENU_SYSTEM` popup at position 0, then right-justified
`HBMMENU_MBAR_MINIMIZE`, `_RESTORE` and `_CLOSE` bitmaps. Programs can see
them, because `GetMenuItemCount` counts them. The choice was real items.

That exposed the next problem. A menu bar here could not be edited at all.
`InsertMenu` on the handle `GetMenu` returns reported success and did nothing.
The bar was the resource blob itself, and its dropdown handles are
`(top+1)<<16 | id` values that programs keep. Inserting at position 0 would
have pointed every held File handle at the system menu instead. So an edited
bar became an *arrangement* beside the blob. Each position is either one of
the blob's tops or an item the bar owns, so a held File handle still means
File after an insert. Every bar walker now reads positions through one set of
helpers: paint, hit testing, dropdown anchoring, mnemonics and
`GetMenuItemRect`. A mouse switch between two positions whose dropdowns both
start at index 0 had to be taught to notice the change. `GetSystemMenu` had
returned one fixed, empty handle for every window. It now builds each window a
real menu with Win98's items for its style, and greys whatever doesn't apply
each time it opens. The caption buttons were extracted into one painter, so
the bar's buttons and the caption's are the same pixels.

![mIRC on main: the maximized Status keeps its own caption and buttons inside the client](assets/wine-assembly-catches-up/mirc-maximized-before.png)

![mIRC now: "mIRC - [Status: …]" in the frame's title, the Status icon and buttons on the frame's bar, and its system menu open](assets/wine-assembly-catches-up/mirc-maximized-sysmenu.png)

The unit tests passed and the menu regression matched the base. The first
click on the icon in the browser made mIRC vanish. The fork's runner turned
that into a wasm trap after a 900 MB allocation request. mIRC walks its
*entire* menu bar on every `WM_INITMENUPOPUP`. It also adds its own commands
to Status's system menu (Desktop, Background ▸, Logging ▸, Font…, all of which
are in the screenshot), which is legitimate and what real Windows shows too.
Mapping wasm function indices to names from the combined WAT gave the chain
`GetSubMenu` → `resource_submenu_bind` → `heap_alloc`, with File's item 11
reading a child count of `0x834`. The cause was older than any of this work.
Every "child of dropdown N" reader went through `menu_dropdown_blob_w`, which
swaps in the *open popup's* blob whenever a popup is up on that window. With
the system menu open on the frame, "File" meant the system menu, and positions
past its end read garbage. The painter and the tracker should see the open
dropdown. `GetSubMenu`, `GetMenuItemCount`, `GetMenuItemID`, `GetMenuState`
and `GetMenuString` describe the window's HMENU whatever happens to be open,
so they now read the window's own menu. A `TrackPopupMenu` over a menu-bar
window could have hit the same trap.

Checking the other buttons found two smaller gaps. mIRC gives Status its
icon with `WM_SETICON`, which `DefWindowProc` had been discarding, so the bar
showed a blank square where the icon belongs. A child minimized from maximized
keeps its maximized bit, which is how `SW_RESTORE` knows to go back to
maximized. So the frame went on showing the child's title and buttons while
it was an icon. "Maximized" now means maximized and not iconic, in one
predicate that every MDI decision asks.

## An icon that closed the window, and the trace that said so

Next: top-level windows had no icon at the left of their title bars. Win98
draws the window's small icon there. It takes the `WM_SETICON` small icon,
then the big one, then the class's. It draws nothing for a tool window or one
without `WS_SYSMENU`. The icon is also a button: `HTSYSMENU`, which opens the
system menu. Painting it took two lookups nobody had needed before. A Win32
class keeps its `hIcon` in the class record, not in the per-window table
Win16 fills. PuTTY sets its dialog's icon with `WM_SETICON`, but the built-in
dialog procedure kept its own short list of defaults and dropped the message.
The placement was measured, not guessed: on a Windows 98 capture of PuTTY the
icon sits at +2,+1 in the caption and the title's first pixels start at +21.
That makes the text advance 16 while the hit box is 18 wide, two numbers that
had first been written as one.

Clicking the icon did nothing. The first two causes found were real. The
dialog-frame input path ignored hit code 3, and the dialog procedure also
dropped `WM_NCLBUTTONDOWN` and `WM_SYSCOMMAND`. Fixing both did not change the
click. By then, a third plausible explanation was forming. This time a trace
got built first instead. The engine gained `set_user_trace(mask)`, and a
`$utrace` call at each decision point in USER: the non-client press, the
default handling of `WM_NCLBUTTONDOWN` and `WM_SYSCOMMAND`, system-menu
tracking, popup open, close and pick. Paired with the renderer's existing
input-routing trace, one run showed the whole path:

```
[user-trace] nc press (hwnd, hit) 0x10008 0x3 0x0
[user-trace] WM_SYSCOMMAND default (hwnd, command, lParam) 0x10008 0xf060 …
```

`0xf060` is `SC_CLOSE`. The icon click was *closing* PuTTY's dialog, and doing
it fast enough that it looked like nothing happened. The press was fine. The
renderer's mouse-up handler closed a dialog on the release of **any** caption
button it had tracked, and it had only ever tracked the close button. Once the
icon joined the tracked buttons, every icon click ended as a close. The
release now closes only when the tracked hit is `HTCLOSE`. After that, the chain
reads the way Win98's does: `WM_NCLBUTTONDOWN(HTSYSMENU)`, then
`SC_MOUSEMENU`, then the system menu under the icon. Picking Close from it sends
`WM_SYSCOMMAND`, which the dialog turns into Cancel. The trace stays in the tree: `--trace-user`
in the fork's runner, and `localStorage["yore.wine.userTrace"]="1"` in pc,
which turns on both halves in the guest worker's console.

![PuTTY on main: no caption icon, and the Wine glyph on its taskbar button](assets/wine-assembly-catches-up/putty-icon-before.png)

![PuTTY now: its icon in the caption and on the taskbar button, and the system menu the icon opens](assets/wine-assembly-catches-up/putty-icon-sysmenu.png)

The taskbar button followed. Win98's taskbar shows the same icon, so the engine
exports `window_shell_icon(hwnd)`. That is the same lookup without the caption's
style rules. The worker rasterizes the icon with the `icon_rasterize_rgba` the
tray icon already used and posts it beside the title. The obvious next step
was blocked, and rightly so. The app code that receives the pixels may not
touch the DOM, and the helper that turns pixels into a data URL lives in
private platform code. The only existing route was a ledgered exception, and
that ledger only shrinks. So the icon crosses as a closed value instead:
`Window.setIconPixels(pixels)`, and a `pixels` form of the glyph spec. Each
renderer realizes it its own way. The DOM renderer encodes a cached data URL,
and the Skia renderer builds the image straight from RGBA with CanvasKit's
`MakeImage`, because it has no DOM at all. The Window's title and icon getters
became reactive, so a program that retitles its window or gives it a new
icon reaches its button at once, not at the next window-list event.

## Working down the list: double-clicks, Alt+Space, and a bold that Windows fakes

With the caption icon in, the next gaps were the things that icon is supposed
to do. Double-clicking it closes the window. That turned out to be a question
about the menu loop, not the mouse. The first press opens the system menu, so
the second press lands while a popup is tracking. Win98 (and Wine) end the
menu on that press and let it through as `WM_NCLBUTTONDBLCLK(HTSYSMENU)`, which
DefWindowProc turns into `SC_CLOSE` unless the class has `CS_NOCLOSE`. So the
engine's open-menu press handler now checks whether the press is on the icon of
the window whose system menu is open. If it came within the double-click time
of the press that opened the menu, it posts the double-click. A caption
double-click became the same kind of message: USER's 500 ms and 4×4 box rule,
then `SC_MAXIMIZE` or `SC_RESTORE` for a window that has a Maximize box. That
one led somewhere else entirely, below.

Alt+Space looked finished on the first try and did nothing in the browser.
The new trace answered it in one run: the renderer saw `key 32` with its own
Alt flag at 0, because the Alt press itself never arrived. Only the modifier
state riding on the Space did. pc already copies modifier flags into the key
state table, so the check now asks that table as well as the flag.

Win98 captions are bold, and ours were not. `MSSansSerif.fon` has no bold
strike, and neither does Wine's. It didn't need one: Windows *simulates* bold
for raster fonts, overstriking each glyph one pixel to the right and widening
each advance by one, with `tmOverhang` 1 in TEXTMETRIC. A Windows 98 capture of
PuTTY's caption, dumped pixel by pixel next to ours, confirmed it. Every advance
was exactly one wider than the regular face. Every stroke was the regular stroke
doubled, except one pixel in "g", which comes from a hand-tuned strike. For a
moment the whole string looked one pixel off. That was my own assumption about
where the two windows sat: measured from the caption icon, the text starts 17
pixels in on both. Because this is GDI behaviour and not a caption special
case, any program asking MS Sans Serif for bold gets it too.

Underlined fonts came next. mIRC's About links should be underlined, and
`lfUnderline` was dropped at `CreateFont`. The same capture shows the line one
row under the descenders: the cell's row ascent + 1, the row DrawText's `&`
prefix underline already used. Underline and strike-out now live in the font
record's flags and reach GetObject's LOGFONT and TEXTMETRIC. Strike-out is
carried but not drawn, because no capture places it yet.

The first version of the test for all this passed for the wrong reason. It read
the DIB's pixels at the bitmap's guest address, but DIB pixels live in their own
backing region. Every read came back as nothing, and "bold ink equals the regular
ink overstruck" is true when both are empty. The test now asserts that the
regular glyph drew ink before comparing anything, and reads the right memory.

## An icon that changed when a dialog closed

The caption double-click went in last, and the first test of it turned up
something much older. mIRC's Status window maximized into the frame exactly as
it should. But the frame's own caption icon was gone, and the taskbar button,
which now reads that icon, fell back to the Wine glyph. The obvious theory was
that mIRC hands the frame a new icon when a child maximizes and we can't draw
it. The trace said otherwise: the only `WM_SETICON`s went to the Status
window, and there was no `SetClassLong` at all.

So the window-icon lookup got a trace of its own, printing the icon and the
class slot every time it answered. The frame's class slot was 0, the colored
mIRC logo, until the About box closed. Then it read 0x0b and a different icon,
and the dead dialog read slot 0. Nothing in the code moves a window's class.
Something was writing on the table. The table sits directly after the paint
scratch ring: sixteen 16-byte RECTs that helpers borrow for a moment, next to
a comment warning never to pass one to a full `MSG` writer, because a `MSG` is
28 bytes.

`MsgWaitForMultipleObjects` did exactly that. It checked for a posted message
by reading it into a scratch slot, and the read writes the time and cursor
position too. Whenever the ring's last slot was the one taken, twelve bytes
went into the class slots of windows 0 to 11. mIRC's message loop lives in
that call, so this happened constantly. Passing no buffer, which the function
already supports as "is anything there?", fixed the first symptom and not the
second: the frame still changed class, now to an empty one.

The second writer was found by a canary rather than by reading. Trace
category 8 compares window 0's class-slot byte at every API entry. The values
it logged climbed like a clock (0x854, 0xbdb, 0x4a0f): `MSG.time`. The modal
dialog pump, which runs while the About box is up, read due timers into a
scratch slot. The timer probe next to the queue probe was a third problem of
its own. It passed the slot's WASM address to a function that writes through
guest addresses, so its `MSG` went somewhere unrelated. The probes now pass
nothing, and the pump reads into a 28-byte buffer of its own. The regression
test checks the bytes past the ring, and where the misaddressed write used to
land, not the table that happened to follow the ring. The first version of it
checked the table, and a new region placed between the two made it pass
without the fix.

![mIRC on main after its About box and a double-click on Status's caption: regular-weight captions, no frame icon, the Wine glyph on the task button, nothing maximized. Below, now: bold captions, Status maximized into the frame, and mIRC's own logo in the caption and on the button](assets/wine-assembly-catches-up/mirc-caption-bold-maximize.png)

## Stock icons, and the dialogs that shouldn't wear one

Next on the list: `LoadIcon(NULL, IDI_APPLICATION)` returned a handle with
nothing behind it. A window without an icon of its own drew none, its taskbar
button kept the generic Wine glyph, and MessageBox ignored its `MB_ICON*` bits
completely. The pixels now come from Wine's own stock icons (`oic_*.ico` from
`dlls/user32/resources/`, LGPL like the rest of Wine), shipped in the fork
under `icons/system/` with a provenance table. Every host mounts them at
`C:\WINDOWS\SYSTEM\OIC_*.ICO`, and the engine decodes one the first time it is
drawn. Each file carries 4-, 8- and 32-bit images at several sizes. The engine
picks the 16 or 32px image at 8 bits per pixel or fewer, which is what a Win98
display of the time would have picked. The test compared the decode against
PIL's reading of the same file and found an exact match. The only surprise was
mine: I expected a navy title bar, and Wine's 8-bit application icon draws it
steel blue.

MessageBox then needed only an SS_ICON static. The WAT static already paints
any HICON it is given with `STM_SETICON`, so the box creates one at id 20 (the
id USER's own MessageBox template uses), moves the message right of it, and
grows by the same amount.

The browser check caught what the unit tests hadn't. The default icon applies
to any window without one, *unless* it has a modal dialog frame, and my check
for that was "WS_EX_DLGMODALFRAME, or DS_MODALFRAME on a window with a dialog
procedure". Notepad's Find dialog passed neither test and came up wearing the
application icon, which Windows 98 never shows there. The engine builds its
system dialogs (MessageBox, Open/Save, Font, Color, Find, Print and the rest)
itself, thirteen of them, all with style `0x90C80000`, which has no
DS_MODALFRAME. The Windows templates for every one of them do have it. They
now carry the bit, and a top-level window of the built-in dialog procedure
that has it counts as a modal frame. Before this, a missing icon and a missing
style bit looked the same on screen. Once a default icon existed, the style bit
started to matter.

![Notepad's "Cannot find" box on main, with no icon and the message against the left edge. Below, now: Wine's information icon with the message beside it, and no icon in either dialog's caption](assets/wine-assembly-catches-up/notepad-messagebox-icon.png)

## Catching up again: 2519 commits later

Three weeks after the first merge, upstream had moved 2519 commits, and so had
pc. The rule for the fork had not changed: upstream is the base, and the fork
is the set of fixes on top of it. So this was another merge, not a rebase.

Git resolved most of it. In 61 files both sides had changed the same code, and
43 of them were WAT. Most were mechanical. Upstream had renamed `host_gdi_*` to
`gdi_native_*`, so every function the fork had added still called the old
names. The hand-written `test_call_*` exports had become generated ones, opted
into per API in `api_table.json`. Where the fork had added an API, it went on
the end of upstream's table, because the gate refuses anything that renumbers
an ID.

Five conflicts were the same feature built twice, once on each side:

- **Static owner-draw.** Both sides taught `SS_OWNERDRAW` to send
  `WM_DRAWITEM`. Upstream's version fills the structure more completely, so it
  stayed, and the fork's test went with the fork's code.
- **Caption buttons.** Upstream's `sysbtn_draw` stayed.
- **TrackPopupMenu with TPM_RETURNCMD.** Upstream now parks the caller until
  the popup closes and returns the pick. That closed a gap this post had listed
  as open.
- **The maximized MDI child.** Both sides moved the child's buttons into the
  frame's menu bar. Upstream painted them onto the bar and hit-tested them
  separately, outside the HMENU. The fork made them real `HBMMENU_*` items of
  the frame's menu, as Windows 98 does, so GetMenuItemCount counts them. The
  fork's version stayed, and upstream's painter and hit test were removed.
- **The window table.** Upstream added new per-window tables sized for 256
  windows. Each was redeclared on `$MAX_WINDOWS`, which is 4096 in the fork.

The build was green and the runner rendered PuTTY and mIRC. That was the
point to stop trusting the merge and compare it with something.

I took the same three programs on pc's `main` and on the re-vendored branch,
one screenshot each. PuTTY got better: the "Basic options" header and the
tree's dotted lines had both been listed as gaps, and both now drew.

![PuTTY's configuration dialog on main, left: no header above the options and no lines in the category tree. Right, after the merge: the sunken "Basic options for your PuTTY session" header, and comctl32's dotted lines joining the tree's items](assets/wine-assembly-catches-up/putty-header-tree.png)

mIRC looked identical until I opened a menu. On `main`, View shows Menubar,
Toolbar, Switchbar and Treebar checked. After the merge none of them were.
The menu still opened and the items still worked, so only a side-by-side
comparison would catch it.

A trace of the menu APIs showed the order of calls. mIRC creates its frame
with menu 80. Then it calls `LoadMenuA(80)`, sets its checks on the handle
that returns, and only then calls `SetMenu`. LoadMenu's handle is the resource
ID tagged with `0x00BE0000`, so `0x00BE0050`. The window, though, recorded its
bar under the bare ID `80`. Upstream's new handle lookup matched the two by
their low 16 bits and found the frame. Then the next step read the handle's
high word as a dropdown position, `0xBE - 1`, which doesn't exist. Every
CheckMenuItem returned -1, and nothing was checked.

The fix treats a tagged handle naming the bar's own resource as the bar. The
regression test loads `calc.exe`'s menu, checks an item through the tagged
handle and reads it back from the dropdown. It fails without the fix.

Then the unit tier: 1517 tests. In this sandbox upstream's own `main` fails
dozens of them: game assets that aren't checked in, a macOS Chrome path, a
browser that isn't there. So a red test on the merge meant nothing by itself.
Every failure was run again on upstream alone, and only the ones upstream
passed counted. There were eight. Two were real bugs. Upstream's default
dialog erase returned the fill's result, 0 when the window has no surface
yet, and the fork's sender reads 0 as "nobody erased it" and erases again. The
other was the harness mounting stock icons through a helper that also
creates every system module stub, so a test of a *missing* `opengl32.dll`
found one. The other six were upstream tests that assumed upstream's
behaviour where the fork had moved on. `DrawIcon` draws at SM_CXICON, as
Wine's does (two tests). A host `WM_CHAR` reaches only a thread that calls
`TranslateMessage`. The fork's 4096-window tables moved one region past a
test's 512 KB fake memory. A WS2_32 ordinal the test used as "unsupported" is
`WSAIsBlocking`, which the fork implements. And the MDI test hit-tested
upstream's painted buttons, which the merge removed. Each test now checks what
it meant to check, by a route that doesn't depend on the difference.

I made one mistake of my own along the way. I grepped the fork's tests for
`test_call_*` names that were no longer exported, found eight, and opted those
APIs into the generated helpers. The tests then failed with *duplicate*
exports, because each one defines its own helpers in its extra WAT. The grep
hadn't looked there. The change was reverted, and the tests passed as they
were.

## What's left

Honest gaps, written into `SOURCE.md`. Notepad's edit loses its initial focus
during startup (upstream too), so its caret appears only after a click.
UDP doesn't leave the virtual LAN. Strike-out is not
drawn. MessageBox plays no sound, and `MB_USERICON` is not drawn. HWND lookups
still scan the window table (up to the high-water mark), and a thread's HWND
range is a lifetime budget, because handles are never reused.

## Lessons

- **A merge that builds is not a merge that works.** Two sides that each
  implemented the same thing leave a seam where their assumptions meet. Here
  one side stored a bar by resource ID and the other looked it up by tagged
  handle. Compare the merged build with both parents on a real program, and
  open its menus.
- **A failing test means nothing until the baseline is run.** When upstream's
  own `main` is red in your environment, run each failure there first, and
  only investigate the ones that differ.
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
- **Registers are evidence.** "GetMessage returned 0" pointed at quit
  flags; `ESP` sitting exactly one hook frame low pointed at the real bug.
- **When a fix for a plausible cause doesn't move the needle, take it back
  out.** The `WS_CLIPCHILDREN` rule was right and irrelevant. An A/B test
  said so in one run.
- **Read the app's loop, not just its calls.** mIRC's Mouse page was blank
  because its `GetDlgItem` walk stops at the first gap. That is legitimate
  code, and it turned one missing window into six missing controls.
- **When a number is written in more than one place, the fix is to make it
  written in one.** The window capacity was a constant plus thirty-two
  literal sizes, and a law that checked only two of them. Teaching the
  compiler that a law can be an extent made the capacity one line and made
  the rewrite provably byte-identical.
- **Measure right after changing a capacity.** Every linear scan in the
  program got sixteen times longer at once. A high-water mark made the cost
  follow the data instead of the capacity.
- **A clip error can hide for years in a coordinate nobody uses.** The
  ancestor clip had been one caption too low all along. It took a window at a
  negative position to make the missing offset cut into anything visible.
- **When an emulator shortcut is a lie, the fix is to stop lying.**
  `InsertMenu` on a bar returned TRUE and did nothing for as long as nothing
  depended on it. Doing what Win98 does, with real items in the frame's
  HMENU, cost an editable bar. That in turn exposed the menu APIs reading
  whichever popup was open, a bug the shortcut had been hiding.
- **A program that walks everything will find what you only half-built.**
  mIRC's recursive walk of its menu bar on every `WM_INITMENUPOPUP` was the
  test that caught the open-popup bug. No unit test had thought to open a
  popup on the same window while asking about its bar.
- **On the third plausible cause, build the instrument.** Two real bugs were
  fixed and the click still did nothing. A trace across the renderer and USER
  named the third in one run: a close, not a dropped press. Leave the trace
  in the tree so the next "nothing happens" costs one run too.
- **A value that changes when nothing should change it is memory
  corruption until proven otherwise.** Look at what sits next to it in
  memory before looking at the code that owns it. The warning comment was
  already there.
- **Test the invariant, not the victim.** "The class table survives" stopped
  failing when an unrelated region moved between the ring and the table.
  "Nothing is written past the ring" doesn't depend on the layout.
- **Guard a comparison test against empty input.** "Bold is regular
  overstruck" held for two blank bitmaps. Assert that the baseline drew
  something before comparing anything to it.
- **Measure from a feature, not from an assumed origin.** A one-pixel "error"
  in the bold caption was my guess about where the window sat. Aligning both
  images on the caption icon made it disappear.
- **A gate that blocks the easy route usually knows the right one.** The
  layering rule refused a data URL in app code. The closed pixels value it
  forced is also the only form a DOM-free renderer can draw.
- **A default changes what a missing bit means.** Thirteen dialogs lacked
  DS_MODALFRAME for years and it showed nowhere, until a default icon made
  "no modal frame" mean "wear the application icon". Look at a real screen
  after adding a fallback, not only at the unit test that asked for it.
- **Choose seams the upstream design already has.** Rebuilding the old
  socket-import bridge on the new code would have fought the virtual LAN.
  One optional hook in it gave pc real internet access with less code than
  before.
