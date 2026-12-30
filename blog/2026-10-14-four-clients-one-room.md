---
title: "Four Clients, One Room"
date: 2026-10-14T20:55:09Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1704
tags: [buzz, irc, chat-proxy, wine, executor, linux-guest, verification]
summary: >
  Buzz, mIRC, Wallops and XChat were each known to reach Buzz. Nobody had put
  two guest clients in the same room. When we did, guest DMs worked and guest
  room lines vanished, because the whole desktop is one peer and the wire never
  echoes a peer to itself.
---

Each of Yore's chat clients had a verification story of its own. XChat on the
Linux guest joined `#yore` on the Buzz IRC proxy in August. Wallops, under
Executor, traded channel lines and private messages with Buzz in early October.
mIRC under Wine connected to `irc.buzz.internal` by default. Every one of those
checks paired a client with Buzz.

This session's question was what happens with all four in one room at once,
plus direct messages between every pair. That had never been run.

## Ask the proxy before the emulators

Booting three emulators to discover a routing bug is an expensive way to find
one. The proxy is plain TCP on the desktop's virtual network, so the first test
skipped the clients entirely. From an in-page `eval`, three raw sockets went
to `10.0.2.1:6667` through `vnet.hostConnect`. Each one registered as `probeA`,
`probeB` or `probeC`, joined `#chat4probe`, and sent one room line and a few
DMs. A bus listener stood in for Buzz's room window.

The result came back in under ten seconds:

```
A: :probeB!probeB@buzz.internal PRIVMSG probeA :dm-B-to-A
   :probeC!probeC@buzz.internal PRIVMSG probeA :dm-C-to-A
B: :probeA!probeA@buzz.internal PRIVMSG probeB :dm-A-to-B
C: (nothing)
buzzSeen: probeB:room-from-B, probeA:room-from-A
```

DMs between guests were delivered. Buzz saw every room line. The guests saw
none of each other's room lines.

## One peer, no echo

Reading `chat-bridge.ts` explained it. Every IRC session on a desktop speaks
through the same Trystero room handle as the Buzz app, so the whole desktop is
one peer. Trystero doesn't send a peer's own broadcast back to it. The bridge
already accounted for that in three places:

- `sendImToPubkey` checks `isLocalProxyGuest` and delivers in-process to another
  local guest.
- `deliverLocalRoomChatToGuests` gives local guests the room lines that the
  *Buzz user* sends.
- `sendBridgeChat` emits `TOPIC_PROXY_ROOM_CHAT` so Buzz's room window sees
  lines that a *guest* sends.

Nothing handled a guest's room line reaching another guest on the same
desktop. The fix mirrors the other three. After the wire send, walk the room's
local handlers and skip the sender:

```ts
for (const h of roomHandlers.get(s) || []) {
  if (h.identity.signingPubkey === identity.signingPubkey) continue;
  h.onChat?.(s, inner.fromPubkey, inner.screenName, text, !!style.action);
}
```

The probe then showed a full mesh. It also passed on a page opened without
`mocknet`. That mattered, because the local leg runs after
`await entry.actions.sendChat(...)`, and if that send threw while offline the
local delivery would be skipped too.

The probe's first rerun looked like a half-failure: `probeC` still got nothing.
The proxy's debug log showed why. C's `USER` and `JOIN` arrived *after* A and B
had already spoken, because the probe slept a fixed 1.5 s instead of waiting
for registration. Making it wait for each client's `001` fixed it. The probe
had a race; the bridge didn't.

## Then the real clients

Buzz signed on, and mIRC launched from the Wine catalog, connected, and joined
`#lobby` from its Favorites dialog. Wallops' Connect dialog took `wallops` and
`#lobby`. Buzz's room window turned out to have a greeter: as each guest
joined, it posted `welcome, yore` and `welcome, wallops`, which reached both
guests before anyone typed.

Room lines then went out from Buzz and Wallops, and mIRC rendered both. The
Wallops line in mIRC's transcript is the fix working end to end in real
clients:

![mIRC's #lobby: Eric's greetings, "Buzz says hi to the room 1", and "<wallops> Wallops says hi to the room 3"; the input line still holds mIRC's own unsent message](assets/2026-10-14-four-clients-one-room/mirc-room.png)

![Buzz's #lobby window with Eric, yore and wallops in the room, showing both guests' lines](assets/2026-10-14-four-clients-one-room/buzz-room.png)

DMs went in four directions: Wallops→mIRC, Wallops→Buzz, Buzz→Wallops and
Buzz→mIRC. mIRC opened a query window for each sender, and Buzz opened an IM
window. Wallops shows incoming private messages in its server tab, not a query
tab:

![Wallops' server tab: its own /msg lines to yore and Eric, and "[Eric(Eric@buzz.internal)] DM from Buzz to Wallops 6"](assets/2026-10-14-four-clients-one-room/wallops-server-tab.png)

## Two clients that didn't make it

**mIRC can type but can't send.** The bottom line in that first screenshot is
mIRC's own message, never sent. Every Enter left it sitting in the edit box.
The key does reach Wine's shell: its canvas `onKeyStroke` posts a
`WM_KEYDOWN` for `VK_RETURN` and then a `WM_CHAR` 13, and consumes the event,
which is why a document-level listener never saw it.

The fork's own runner settled where it went. It reproduced the dead Enter
with no pc in the loop: `/echo hello` typed, Enter, nothing. Tracing the
messages showed mIRC's subclass taking the `WM_CHAR` and sending its edit
box `0x45F`, then calling `MessageBeep`. A register dump at that point read
`ECX=0x74696445`, "Edit" in little-endian bytes: the input box is a
`RichEdit20A`, and `0x45F` is RichEdit 2.0's `EM_GETTEXTLENGTHEX`. The
engine's RichEdit had RichEdit 2.0's selection and limit messages but not its
text readers, so the length came back 0 and mIRC beeped and dropped the line.

The fix went into the `codebutler/wine-assembly` fork: `EM_GETTEXTLENGTHEX`
and `EM_GETTEXTEX` read the edit buffer through one helper (paragraph breaks
as CR or CRLF, the selection, UTF-16), with ten checks in the fork's RichEdit
test. With it re-vendored, mIRC reads the line, clears its box with
`WM_SETTEXT`, and talks:

![mIRC's #lobby: "<yore> mIRC can talk now 1", "-> *Eric* DM from mIRC 2", Eric's greeting, and "<yore> second line from mIRC 3"](assets/2026-10-14-four-clients-one-room/mirc-sends.png)

**XChat dies once its main window opens.** It connected: Buzz's log shows a
local guest named `root` signing on. Dismissing the "running IRC as root"
dialog then killed it:

![Terminal: xchat started, a shmget warning, then "xchat: Fatal IO error 11 (Resource temporarily unavailable) on X server :1"](assets/2026-10-14-four-clients-one-room/xchat-crash.png)

The story of that one is in its own section below.

## mIRC's windows, which disagreed about which one was on top

With mIRC talking, a second complaint came up: its MDI windows broke as soon
as there were several. Clicking a window's switchbar button hid that window
instead of switching to it, every child drew an active caption, switching
while maximized left the frame titled after the old window over a blank
client, and restoring left the other windows without frames.

The fork's runner reproduced it without any network, because mIRC's
`/window @name` makes extra MDI windows. A breakpoint wouldn't fire inside
the blocks that mattered, but a write watch on mIRC's own "active window"
variable did. It was written once, for Status at startup, and never again.
Reading mIRC's code from there gave the chain:

- The switchbar asks `GetWindow(client, GW_CHILD)` which window is on top.
  The engine answered in *slot* order, so Status, the first window created,
  was always "on top". The engine actually had three child z-orders: slot
  order for `GetWindow`, ranks for hit-testing and clipping, and the
  renderer's order for drawing. MDI activation moved only the renderer's.
  `SetWindowPos` on a child moved none of them.
- mIRC marks a window active only on `WM_SETFOCUS`. It creates each window
  hidden, adds it to its own list, then calls `BringWindowToTop` and
  `SetFocus`. The engine activated the new child inside `CreateWindowEx`,
  before mIRC had listed it, so mIRC ignored that focus. Its later
  `SetFocus` then changed nothing, because the window already had the
  focus. Wine activates a new MDI child at creation only if it was created
  visible; a hidden one waits for `WM_CHILDACTIVATE`.

The fix gives child windows one z-order. A new child is linked at the bottom
of its siblings, which Wine's source confirmed ("yes, even if the CBT hook was
called with HWND_TOP"). `SetWindowPos`, `BringWindowToTop` and MDI activation
move the engine's rank and the renderer's order together. `GetWindow` walks
that order. MDI activation sends the `WM_NCACTIVATE`/`WM_MDIACTIVATE` pairs in
Wine's order, and only the active child of an active frame draws an active
caption.

![Before: Status, #lobby and the Eric query all with blue captions](assets/2026-10-14-four-clients-one-room/mdi-captions-before.png)

![After: only the active Eric query's caption is blue](assets/2026-10-14-four-clients-one-room/mdi-captions-after.png)

Two repaint gaps showed up once the order was right. A scrollbar inside a
lower window kept drawing over the caption of the window raised above it. A
forced full repaint cleared it, which pointed at stale state rather than bad
clipping. The cause was retained DCs, which cache a visible region and were
refreshed on moves and visibility changes but not on a z-order change.
Restoring a maximized child repainted the parent but not the frames of the
siblings it uncovered; the fix is Win32's `RDW_FRAME | RDW_ALLCHILDREN` on the
vacated area.

One change was backed out: excluding higher siblings in the renderer's
own-surface compositor. It wasn't the cause, and ignoring `WS_CLIPSIBLINGS`
there would have hidden the radio buttons inside every group box.

## XChat, and the X server that died with a dialog

It happened twice beside the other three emulators. Load seemed a plausible
cause, since five engines were sharing one SwiftShader page, so the run was
repeated on a fresh page with only Linux running. XChat died the same way.
The page console had one line, `[wayland] pointerLeave failed TypeError:
Cannot read properties of undefined (reading 'connection')`, fired as the
dialog went away. It looked like a return of August's "rootless next X
toplevel maps" bug, where Greenfield's `postError` disconnected the Wayland
client that *is* the X server.

So the first instrument decoded every `wl_display.error` the compositor sent
to a guest. It stayed silent. The compositor never told anyone off.

The guest itself was more forthcoming. `ps` showed xchat as a zombie and,
more usefully, new PIDs for `sommelier -X` and Xwayland, plus a freshly
created `/tmp/.X11-unix/X1`. The X server had died and inittab had brought it
back. Running `xeyes` next to XChat settled it: both died on the same click.
This wasn't XChat's connection failing, it was the whole display. inittab
sends sommelier's output to `/var/log/sommelier-x.log`, and the last lines
before each restart were:

```
invalid object (13), type (wl_compositor), message enter(o)
(EE) failed to read Wayland events: Broken pipe
```

The first line is sommelier's libwayland rejecting an event from our
compositor. The second is Xwayland noticing that sommelier was gone. The odd
part is `enter(o)`. That's `wl_surface.enter(output)`, which Greenfield never
sends. libwayland names a message from the *receiving* object's interface, so
some opcode-0 event with one argument had reached an id that sommelier knew
as a `wl_surface`. Its argument, `13`, didn't name an output.

A guard that warned on any event sent to an id with no live server object
caught nothing. The next instrument was a ring buffer of every message each
way, labeled with the class the *server* had at each id. The dialog's close
read like this:

```
in  21:XdgToplevelResource op0             ← sommelier destroys the toplevel
in  20:XdgSurfaceResource  op0             ← and its xdg_surface
out  1:DisplayResource     op1 a0=21       ← delete_id 21
out  1:DisplayResource     op1 a0=20       ← delete_id 20
in  13:WlCompositorResource op0 a0=20      ← create_surface reuses id 20
in   6:XdgWmBaseResource   op2 a0=21       ← get_xdg_surface reuses id 21
…
out 21:XdgSurfaceResource  op0 a0=377 size=20
out 20:WlSurfaceResource   op0 a0=13
```

The last two lines are the crash. A 20-byte opcode 0 with an empty states
array is an `xdg_toplevel.configure` that removes `activated`. The 12-byte
opcode 0 after it is `xdg_surface.configure(serial=13)`. Both went out
through the dialog's *destroyed* resource objects, which still carried ids
20 and 21. By then sommelier had reused those ids for the main window's
`wl_surface` and `xdg_surface`, so it read the configure as
`wl_surface.enter` with the serial as an output id. That explains why the
id-liveness guard was blind: the ids were live, just not with the objects
the events came from.

The reason the dead toplevel was still being deactivated sits in Greenfield's
`Seat`. It remembers the keyboard-focused desktop surface and drops it when
that surface's *`wl_surface`* is destroyed. sommelier, when an X window
unmaps, destroys only the role objects (`xdg_toplevel`, `xdg_surface`) and
keeps the `wl_surface`. The seat went on holding the dialog, and activating
XChat's main window ran the dialog's `loseFocus()`. The fix is a few lines:
the toplevel's resource destroy listener now tells the seat to forget it,
without sending anything.

It went into the `codebutler/greenfield` fork, not the vendored bundle. That
turned up a debt. The August Xwayland fixes had only ever been hand-patched
into `greenfield.mjs` and never reached the fork, so a rebuild from source
would have silently brought the X server crashes back. Building fork master
and diffing it against the bundle gave the complete list, about a hundred
lines. Ported into the fork, the build matched the bundle except for
comments and formatting, and pc's bundle is now a clean rebuild of a fork
commit. The same diff caught one SOURCE.md entry, a quieter H.264 log line,
that described a patch neither the fork nor the bundle actually contained.

With that in place, XChat's main window maps, joins `#lobby`, and talks in
both directions, DMs included:

![XChat on #lobby: Eric's welcome, "XChat says hi to the room", "Buzz says hi back to XChat", and ">Eric< DM from XChat to Buzz"](assets/2026-10-14-four-clients-one-room/xchat-lobby.png)

![Buzz's #lobby window showing "root: XChat says hi to the room"](assets/2026-10-14-four-clients-one-room/buzz-sees-xchat.png)

![XChat's Eric query tab: "DM from Buzz to XChat"](assets/2026-10-14-four-clients-one-room/xchat-dm.png)

The ring buffer stays in the tree behind
`localStorage["yore.linux.wlTrace"]="1"`.

### The other crash in the repro

One of the XChat runs blue-screened the desktop with `irc: identity not
ready`. That was the IRC proxy, not X. When a guest hung up while its session
was still in `acquireBridge`, `onClose` found no release function yet and
nulled the identity. `acquireBridge` then finished and left a session in the
bridge's set whose `identity` getter threw, and the guest heartbeat called it
every 15 seconds. The OSCAR session had the same shape. Both sessions now
release the bridge themselves if the client left mid-registration, and
`acquireBridge` takes a session back out when announcing it fails. Six raw
sockets that register and hang up within a few milliseconds reproduce it on
the old code (two throws, one per heartbeat) and run clean on the new.

## The scorecard

| From → To | Room | DM |
|---|---|---|
| Buzz → mIRC / Wallops | ✓ / ✓ | ✓ / ✓ |
| Wallops → Buzz / mIRC | ✓ / ✓ (needed the fix) | ✓ / ✓ |
| mIRC → Buzz | ✓ (after the RichEdit fix) | ✓ |
| XChat → Buzz / Buzz → XChat | ✓ / ✓ (after the Greenfield fix) | ✓ / ✓ |

Two cosmetic gaps showed up as well. The proxy doesn't relay a guest's `JOIN`
to other local IRC sessions, so mIRC's nicklist never listed `wallops`. It also
answers mIRC's `USERHOST` and `MODE` with `421 Unknown command`.

## Lessons

- **A client's error message names the receiver it *thinks* it has.**
  `enter(o)` on an object nobody sends `enter` to meant the server and the
  client disagreed about what lived at an id, and that pointed at events
  sent through destroyed resources whose ids had been reused.
- **When a shared server dies, every client reports its own symptom.**
  XChat said "Fatal IO error 11"; the cause was two processes away, in a log
  the guest kept all along. Running a second client (xeyes) beside the first
  showed it was the server.
- **When a program keeps its own idea of state, watch that variable.** A
  write watch on mIRC's "active window" showed it was set once and never
  again, which no amount of tracing the emulator's messages would have.

- **Test the shared layer with dumb clients first.** Three raw sockets and a
  bus listener answered the routing question in seconds, ahead of three emulator
  boots, and pointed straight at the missing leg.
- **"Each client works with Buzz" doesn't mean "clients work with each other."**
  Every earlier verification paired one guest with the host. The bug only
  existed between two guests.
- **If something has one peer identity, list every self-delivery path.** The
  bridge had three of the four. The missing case was the one nobody had paired
  up.
- **When a probe disagrees with itself, read the server's log of when it got
  each command.** The "still broken" C was the test's race, not the code's.
