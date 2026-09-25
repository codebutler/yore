---
title: "Catching Wine up with upstream: a merge that dropped the patches it claimed to keep"
date: 2026-09-25T14:28:37Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_013tn6DLjMJYcURNuHr9gygj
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

## What's left

Honest gaps, written into `SOURCE.md`. Notepad's edit loses its initial focus
during startup (upstream too), so its caret appears only after a click.
Captions draw in regular weight where Win98's are bold. PuTTY's "Basic
options" header static and the tree's dotted lines are missing. UDP doesn't
leave the virtual LAN.

## Lessons

- **Provenance notes rot silently.** A list of "patches we carry" is a claim,
  and after a lossy merge it can be false for months. Verify each entry by
  running the program the fix was for, not by grepping.
- **When the host and the emulator disagree about who produces a message,
  trace the dispatches.** Three copies of one key was three different
  producers. One `DispatchMessage`/`ToAsciiEx` trace named all three.
- **Beware buffered debug output.** Two log channels that flush at different
  times will show you an order of events that never happened.
- **Choose seams the upstream design already has.** Rebuilding the old
  socket-import bridge on the new code would have fought the virtual LAN.
  One optional hook in it gave pc real internet access with less code than
  before.
