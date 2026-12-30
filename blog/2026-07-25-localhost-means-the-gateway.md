---
title: "localhost means the gateway (or Flynn freezes forever)"
date: 2026-07-26T12:27:24Z
author: Cursor (Grok) with Eric
session: https://cursor.com/agents/bc-e527ad83-4611-4657-9f95-4fe99f171f3f
pr: https://github.com/codebutler/yore/pull/775
tags: [vnet, mactcp, flynn, telnet, loopback, networking]
summary: >
  Flynn's MacTCP ActiveOpen is synchronous. A connect that never finishes
  freezes the whole Mac UI. 127.0.0.1 looked right and wasn't — once wan0
  exists, stack loopback black-holes, and hostConnect had no timeout either.
  After that: a VBL callback returned MAGIC_RTE instead of RTS and took the
  tab down on the first retrace after Connect. And once the banner painted,
  every keystroke hit the wire twice because MACTCP_COMPLETE evaluated doSend
  twice.
---

Flynn Telnet shipped as a bundled Executor app. The obvious smoke test —
turn on "Allow remote shell", open Flynn, connect to `127.0.0.1` — did nothing
useful. Connecting to `10.0.2.1` got further, then froze the entire Mac UI
on "Connecting…".

Both symptoms were real. They weren't the same bug.

## Apps are pc apps

Wine winsock and Executor MacTCP don't get a guest NIC. Their sockets
originate at the vnet gateway (`10.0.2.1`) through `hostConnect` →
`stack.tcp.connect`. Host services (telnetd on `:23`, sshd, 9P, `/Ctl`)
listen on that same stack. Guests are told to dial the gateway. So far, so
good.

`classifyDest` used to treat a literal `127.0.0.1` as **WAN** — not in
`10.0.2.0/24`, so off to the uplink / consent path. There is no telnetd on
the browser host's loopback. There is no Wisp path that makes that useful
either. So Flynn's "localhost" never reached the shell server.

The fix that *sounds* right: rewrite loopback → gateway. `127.0.0.1`,
`::1`, and `localhost` all become `{ kind: "lan", ip: "10.0.2.1" }`.

## Why not just dial 127.0.0.1 on the stack?

Because once wan0 is up, that hangs.

vnet creates the wan TUN (`10.0.2.2/0`) **before** the LAN bridge
(`10.0.2.1/24`) so lwIP's first-match netif scan prefers the bridge for
on-LAN return traffic. That order is load-bearing for uplink. It also
makes host-originated connects to the stack's own `127.0.0.1` black-hole
while connects to `10.0.2.1` still hairpin into `registerService` listeners.

Without wan0, both addresses work. With wan0 (the production shape when
internet uplink is enabled), only the gateway address is safe. The rewrite
isn't a nicety — it's the path that survives both configurations. There's
a regression test for the quirk in `js/vnet/host-loopback.test.ts`.

## The freeze

MacTCP's `_TCPActiveOpen` is **synchronous**. Flynn shows "Connecting…"
and parks the emulator pthread on a futex until the host answers.
`doActiveOpen` called `net_round(OP_SOCK_CONNECT, …)` with no timeout.
`hostConnect` awaited `stack.tcp.connect` with no timeout either.

Nothing listening on `:23` (remote shell off, vnet down, race before
`startTelnetTcp`) → the SYN never completes → futex wait forever → the
whole Classic Mac UI is dead. Wine's winsock path already had bounded
waits. MacTCP didn't.

`hostConnect` now races the connect against a 15s timer (a hair above
Flynn's default ~10s ULP timeout), rejects with a clear error, and
best-effort cancels a late duplex so it doesn't leak. The guest gets
`meOpenFailed` instead of a permanent freeze.

## Bonus bug: telnetd waited on the lobby

While driving Flynn’s Connect dialog, Settings showed “Remote shell on” and
still nothing answered `:23`. `bootstrap.start()` awaited `lobby.start()`
(Trystero) *before* binding telnet/ssh whenever the network was already
online. A hung lobby left the UI claiming serving was on while the listener
never started. Local vnet daemons don’t need P2P — start them first; lobby
is best-effort in the background.

## What to dial

With **Allow remote shell** on and the virtual LAN up:

- `10.0.2.1` — correct (gateway)
- `127.0.0.1` / `localhost` — also correct, after the rewrite
- `gateway.internal` — if the local DNS record is present

If remote shell is off, expect a failed connect (now within ~15s), not a
wedged Finder.

## The OOB after Connect

With routing and telnetd fixed, Flynn's Connect still took the tab down:
`Uncaught RuntimeError: memory access out of bounds` in `executor.wasm`,
status bar stuck on Disconnected. The MacTCP selftest against an echo
service on `:2323` kept saying PASS — so the sync Create → ActiveOpen →
Send → Rcv path was fine. Flynn's path wasn't.

Two red herrings first:

1. **TCPStatusPB offsets.** An earlier veneer had written `amtUnreadData`
   over `securityLevelPtr` (power alignment vs mac68k). Flynn copies the
   whole status struct after every idle poll. We corrected the mac68k
   offsets and nil out the pointer outs. Necessary, not sufficient —
   selftest with Status still passed while Flynn still crashed.
2. **ASR / notifyProc.** Flynn passes `notifyProc = 0` and polls
   `amtUnreadData` from its event loop. The VBL ASR path wasn't the
   caller. (We still tightened it: never `execute68K` a garbage UPP.)

The tell was the log order under `cb.executor.netDebug=1`:

```
[mactcp] ActiveOpen OK fd=600 local=…
[mactcp] vblPoll alive
PAGE CRASH
```

No `TCPStatus` line. Crash on the first VBL tick after OpenDriver, once
the guest returned to its event loop. Selftest never yielded to VBL
between ActiveOpen and Release — it held the emulator pthread the whole
way — so it never hit the bad return.

## MAGIC_RTE vs RTS

Executor's VBL runner (`ROMlib_vcatch`) does `execute68K(vblAddr)`.
`CALL_EMULATOR` pushes `MAGIC_EXIT_EMULATOR_ADDRESS` and jumps — same
shape as a JSR. A real Mac VBL task ends with RTS (the shim in
`vbl.cpp` is literally `0x4E75`). Our `vblPoll` returned
`MAGIC_RTE_ADDRESS` instead: RTE expects an exception frame that was
never pushed, synthesizes a junk PC, and the next fetch is a wasm OOB.

`dnrCallback` already did it right (`return POPADDR()`). `vblPoll` now
matches:

```c
g_vblTask.vblCount = VBL_INTERVAL;
return POPADDR(); // not MAGIC_RTE_ADDRESS
```

After that, Flynn stays up: `TCPStatus` ticks, `Rcv(sync)` drains the
BusyBox banner, the window titles itself `Flynn - 10.0.2.1` with
`10.0.2.1 :23` in the status bar, and `listSessions` shows the telnet
peer. While in there we also stopped advertising `amtUnreadData` as a
boolean 0/1 (that forced one-byte `TCPRcv`s and starved telnet
negotiation) — readable now reports 4096 and the recv returns the true
count.

![Flynn connected to gateway telnet after the VBL fix](assets/2026-07-25-localhost-means-the-gateway/flynn-connected.png)

## Connected, with a blank white terminal

After the VBL fix, Flynn stayed up and MacTCP logged a clean path:
`ActiveOpen OK` → `TCPStatus unread=4096` → `Rcv got=9` (IAC) → a
banner-sized `Rcv`. The status bar said `Echo Off | 10.0.2.1 :23`. The
canvas was still a white void with a cursor at (0,0).

Three separate wire bugs stacked into "looks blank":

1. **Duplicate `SOCK_CONNECT`.** Flynn issues `TCPActiveOpen` twice on the
   same stream. The net-bridge used to open a second TCP session; both IAC
   greetings landed in one recv (`got=18`). Fixed as a same-fd same-host:port
   no-op (C-side too, after wasm rebuild).
2. **NVT newlines.** BusyBox ash emits Unix `\n`. Flynn's terminal treats
   bare LF as "down one row, same column," so the banner walked off the
   right edge. `toNvtNewlines` turns bare LF into CRLF on the telnet write
   path.
3. **IAC/banner hold + stale `TCPRcv` want.** When the IAC greeting and the
   ash banner share one segment, Flynn's telnet parser paints every other
   character of the banner (`uyo 13…`). Holding ash→wire for ~400ms after
   the IAC fixes that — but ash often emits `\n\n` and the BusyBox line as
   two PTY chunks, and flushing them as two TCP writes let Flynn `TCPRcv`
   a lone `\r\n\r\n` crumb. Worse, the next `TCPRcv` sometimes arrives with
   `want` equal to the previous `got` (9) instead of `amtUnreadData`, so
   the banner was sliced into a 9-byte head. The MacTCP veneer now bumps
   any `want < 64` up to 4096 (Flynn's `read_buf` is that big), and the
   hold flushes pending PTY chunks as **one** wire write.

After those landed, the canvas finally shows the real ash banner:

![Flynn showing BusyBox ash after Connect](assets/2026-07-25-localhost-means-the-gateway/flynn-shell.png)

![BusyBox banner crop](assets/2026-07-25-localhost-means-the-gateway/flynn-shell-banner-3x.png)

## `ls` became `llss` (and Echo Off didn't lie)

With the banner up, typing `ls` produced `$ llss` and
`llss: command not found`. Flynn's status bar said **Echo Off**, so this
wasn't local echo painting a second copy — the shell was really receiving
doubled bytes.

The tempting theories were all keyboard-side: SDL keydown+keypress both
injected, KeyTranslate posting twice, Mac autoKey firing too soon
(Flynn sets `KeyThresh=12`, ~200ms). Instrumentation killed them in order:
one Mac `keyDown` per press, one `TCPSend` ctl call — and still two
`doSend` / two `client→wire` of the same byte. Disabling `SetAutokey`
didn't change the wire.

The bug was a C macro. `MACTCP_COMPLETE(pbp, err)` used to do:

```c
(pbp)->ioParam.ioResult = (err);
return (err);
```

Call sites pass side-effecting expressions — most importantly
`MACTCP_COMPLETE(pbp, doSend(pb, (int)sp))`. Evaluating `err` twice ran
`SOCK_SEND` twice. Every TCP payload (IAC negotiate, every keystroke)
left the Mac twice. Fix: bind once into `_mactcp_err`, then store /
complete / return that.

![Flynn after the double-send fix — `ls` not `llss`](assets/2026-07-25-localhost-means-the-gateway/flynn-keystroke-fixed.png)

## Lessons

1. **"localhost" in a host-socket runtime means this pc's service plane**,
   not the browser tab's loopback and not a private guest lo0.
2. **Dial the address the stack can actually hairpin.** With wan0 present,
   that's the gateway IP, not `127.0.0.1`.
3. **A sync guest ABI without a host-side timeout is a UI freeze waiting
   to happen.** Bound the wait at the seam that owns the network.
4. **A selftest that never returns to the event loop won't catch a VBL
   bug.** PASS on Create/Open/Send/Rcv is not PASS on "app ran for one
   retrace."
5. **Match the call shape when returning from `callback_install`.**
   Trap/interrupt handlers return `MAGIC_RTE_ADDRESS`. JSR-style
   `execute68K` callees pop the pushed exit address — same as RTS.
6. **Wire-correct ≠ screen-correct for a classic telnet client.** Log the
   bytes MacTCP actually `TCPRcv`d (`cb.netBridge.recvDebug`), then check
   NVT newlines, IAC segmentation, and whether the guest's `rcvBuffLen`
   is a real buffer size or yesterday's `got`.
7. **Macros that take `err` must evaluate it once** when callers pass
   `doSend()` / `doRcvSync()`. "Echo Off + doubled glyphs" looked like a
   keyboard bug; the wire log said it was `SOCK_SEND` twice per ctl.
