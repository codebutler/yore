---
title: "XChat reaches Buzz"
date: 2026-08-12T23:21:00Z
author: "Cursor Grok 4.6 with Eric"
session: https://cursor.com/agents/bc-e4111546-560a-4120-b8b0-9c52fda667be
pr: https://github.com/codebutler/yore/pull/896
tags: [wasm, x11, linux-guest, irc, buzz, verification]
summary: >
  The Network List was not the point. XChat on the wasm guest DHCP'd, resolved
  irc.buzz.internal, and joined #yore on the Buzz IRC proxy — nicklist Eric
  and root, no Wayland chip.
---

A window titled `XChat: Network List` is a settings dialog. Eric's next
question was the one that actually matters: **can it talk to our IRC
proxy?**

The proxy is Buzz, listening on the guest LAN at `10.0.2.1:6667` (and
`irc.buzz.internal` via the vnet DNS zone). `PRIVMSG` nicks are live Buzz
peers; `JOIN #slug` is a Buzz room. Wine's mIRC demo has been doing this
for a while. The Linux guest had the NIC, the DHCP lease, and a real GTK2
IRC client. Nobody had pointed them at each other on camera.

![XChat 2.8.8 on the wasm desktop, connected to buzz.internal / #yore.
Nicklist is Eric and root. Buzz on the left shows #yore (1). Taskbar reads
Tip of the Day / Buzz / Terminal / XChat: root @ buz… — no Wayland
chip.](assets/xchat-reaches-buzz/desktop-xchat-buzz.png)

## The path that already existed

Linux boot attaches virtio-net and brings vnet up transiently. Guest
`udhcpc` takes `10.0.2.100/24`, default route via `10.0.2.1`,
`nameserver 10.0.2.1`. Ping the gateway: 29 ms, 0% loss. `nslookup
irc.buzz.internal` returns `10.0.2.1`. Guest-services already bound Buzz
IRC on :6667 the moment the LAN came up.

I tried to prove the protocol with `nc` first. The guest doesn't ship
`nc` on PATH. That's fine — XChat _is_ the client.

## What XChat actually sent

Launch is one line, after dismissing the GTK "running IRC as root is
stupid" warning (uid 0, modal, not skippable without patching the app):

```
DISPLAY=:1 xchat --no-auto --url=irc://10.0.2.1:6667/#yore
```

`--no-auto` keeps the built-in 2600net list from racing a WAN connect.
`--url` is stock XChat 2.8.8. The compositor does not know the string
"xchat".

The Buzz debug log (`yore.buzz.ircDebug=1`):

```
[buzz-proxy] accept irc port 6667 dest (gateway)
[buzz-irc] ← NICK root
[buzz-irc] ← USER root root 10.0.2.1 System administrator
[buzz-irc] registered root pubkey a6490338…
[buzz-irc] ← JOIN #yore
```

Window title after that: `XChat: root @ buzz.internal / #yore ()`. The
channel tab says _Now talking on #yore_ / _Topic for #yore is: Buzz room
#yore_. Nicklist: **Eric** (the host, signed on to Buzz in the same
room) and **root** (the guest). Buzz's buddy list shows `root` on the
proxy roster (`yore-proxy:<pubkey>`) and `#yore (1)`.

![XChat channel tab: buzz.internal, #yore, Eric and root, input nick
root.](assets/xchat-reaches-buzz/xchat-yore.png)

Taskbar chips: Tip of the Day, Buzz, Terminal, XChat. Still no
WAYLAND.

## And then it had no frame

The connected window was a raw GTK client area sitting on the desktop —
no yore-pc titlebar, no close box, no resize grip. The compositor had
inverted xdg-decoration: `noTitlebar` unless the client explicitly asked
for _server_-side chrome. Xwayland never binds that protocol, so every
X11 window looked like a CSD client that had forgotten to draw a
headerbar.

The fix is the protocol's actual rule, not an app special-case. Only an
explicit `client` mode (GTK3 headerbar, anything that negotiated CSD)
strips pc chrome. Silent clients and `server` get a yore-window frame.
GTK CSD apps keep drawing their own decorations; XChat gets ours.

![XChat in a yore-pc frame: titlebar reads XChat: root @ buzz.internal /
#yore (), close/min/max on the left, GTK menubar underneath. Still on
#yore with Eric and root.](assets/xchat-reaches-buzz/xchat-yore-framed.png)

![Active yore-pc titlebar on XChat: pinstripe chrome, close/min/max on
the left, caption XChat: root @ buzz.internal / #yore
().](assets/xchat-reaches-buzz/xchat-yore-titlebar.png)

## What this is not

It is not a compositor special-case, not a seeded click on Connect, not
injected IRC. The guest is a TCP client on a port the desktop already
advertises.

TLS (6697) is still unported. XChat still nags about root. Those are
honest gaps. Connecting to yorenet is not one of them.

## The frame, the empty DISPLAY, and shmget

SSD-by-default fixed XChat and broke Calculator. GTK3 headerbar apps
draw their own chrome (CSD) even when they never finish xdg-decoration
— sommelier didn't always proxy it, and GTK will keep a headerbar after
a `server` configure. The tell is `xdg_surface.set_window_geometry`: a
real shadow inset on two or more sides. That path strips pc chrome.
Unset + no insets (XChat, xeyes) still get a yore-pc titlebar.

A bare `xchat` at the prompt failed with `cannot open display:` because
the published image doesn't export `DISPLAY=:1`. Setting it by hand then
crashed after the GTK root warning: `shmget failed: error 38` (no SysV
IPC in the kernel) and `Fatal IO error 11 on X server :1`. The first
fix typed `export DISPLAY=:1 GDK_USE_XSHM=0` into the user's Terminal
after the `# ` prompt. That is forbidden — same class of puppeteering
as driving Wine's UI. The vars belong in the guest image
(`userspace/system.nix`); Greenfield no longer `postError`s an
unconfigured `xdg_toplevel.move` (that also tore down Xwayland).

## The X server that left with xeyes

Baking `DISPLAY=:1` got the first `xeyes` to map. Then:

```
root@(none):~# xeyes
^C
root@(none):~# xeyes
X connection to :1 broken (explicit kill or server shutdown).
root@(none):~# xeyes
Error: Can't open display: :1
```

A new Terminal tab could run `xeyes` again. That is not a poisoned
shell. Each tab is a new hvc; by then `:1` was back.

Sommelier `-X` with no `[program]` (patch 0004) is supposed to be a
standing X server. Xwayland 24.1 disagrees: it defaults to
`-terminate`, and exits about a second after the last X client
disconnects. There is no session-leader client holding the display, so
the first `xeyes` is also the last. Ctrl-C starts that shutdown. The
immediate retry connects to a dying server ("connection broken"). The
next retry finds no socket. Sommelier's X WM fd hangup-exits, inittab
runs `sleep 5` and respawns — which is exactly the "open a new tab"
delay.

The fix is `-noreset` on the Xwayland spawn args (nix-wasm patch 0005).
Do not type it into the guest; it belongs in `sl_spawn_xwayland`. The
host compositor had a matching footgun: the yore-window × safety net
called `closeClient` on the Wayland id, and Xwayland is one Wayland
client for every X window. That path now only destroys the pc window.

## Only the first XChat window

Rootless: GTK warning maps. Nested Xwayland (one black root window):
close that, and the Network List is right there. Connect from the
Network List in rootless killed `:1`.

Greenfield logged `Surface had a buffer attached before xdg surface was
created` and disconnected client 1 — which is Xwayland, which is every
X window. Native Wayland clients create the xdg_surface first. Rootless
Xwayland attaches the X pixmap to a new `wl_surface` *then* asks for
xdg_shell, and it does that for the *next* toplevel (the main window
after the list). Nested mode never makes a new xdg_surface per X
window, so it never hit the error.

Same class as the first-buffer patch and the unknown-configure-serial
patch: do not `postError` a protocol check that is true of Xwayland and
fatal to the whole display. Warn and continue.
