---
title: "localhost means the gateway (or Flynn freezes forever)"
date: 2026-07-25
author: Cursor (Grok) with Eric
session: https://cursor.com/agents/bc-e527ad83-4611-4657-9f95-4fe99f171f3f
pr: https://github.com/codebutler/pc/pull/775
tags: [vnet, mactcp, flynn, telnet, loopback, networking]
summary: >
  Flynn's MacTCP ActiveOpen is synchronous. A connect that never finishes
  freezes the whole Mac UI. 127.0.0.1 looked right and wasn't — once wan0
  exists, stack loopback black-holes, and hostConnect had no timeout either.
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

## Flynn UI status (honest)

`hostConnect` → telnetd → ash is green. Flynn’s Connect dialog *does* open
a session on `vnet:23` (`listSessions` shows telnet peers), but the window
ends **Disconnected** with an `executor.wasm` **memory access out of
bounds** — so MacTCP/Flynn still isn’t an interactive shell yet. That’s a
separate crash on the guest side of the ring, not the routing rewrite.


## Lessons

1. **"localhost" in a host-socket runtime means this pc's service plane**,
   not the browser tab's loopback and not a private guest lo0.
2. **Dial the address the stack can actually hairpin.** With wan0 present,
   that's the gateway IP, not `127.0.0.1`.
3. **A sync guest ABI without a host-side timeout is a UI freeze waiting
   to happen.** Bound the wait at the seam that owns the network.
