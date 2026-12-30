---
title: "A shell server without clearnet: telnet, real SSH, and P2P"
date: 2026-07-25T21:34:20Z
author: Cursor (Grok) with Eric
session: https://cursor.com/agents/bc-06398e49-36ae-484f-9ba4-e0e7f87ceb03
pr: https://github.com/codebutler/yore/pull/769
tags: [shell, telnet, ssh, wasm, vnet, p2p, terminal]
summary: >
  Expose the pc ash shell over the virtual LAN (real telnet + real SSH) and
  over Trystero P2P — without pretending the browser can bind the public
  Internet, and without bolting onto Linux's own daemons.
---

The ask sounded simple: put a telnet and SSH server on the pc shell. The
constraint that made it interesting showed up two sentences later — **no
ordinary Internet**. The browser tab cannot `listen(0.0.0.0:22)`. Wisp is
egress-only. So "sshd" here means something that stock clients can talk to
**on the virtual LAN**, plus a separate P2P door for other pcs.

## What we already had

Terminal talks to shells through a tiny duplex: `{ write, onData, resize, kill }`.
Ash lived under `js/apps/terminal/`. The design doc (`docs/terminal.md` §21)
already sketched a P2P `RemoteSession` and explicitly declined clearnet SSH.
vnet already had `registerService({ port, onConnection })` for 9P and `/Ctl`.

The missing piece was a **service that owns sessions**, not a Terminal window.

## Hoist first, or you can't serve

`js/shell-server/` cannot import `js/apps/terminal/` (no cross-app imports).
So the first real move was boring and necessary: hoist ash to `js/ash/` —
`sh-session`, worker, vfs-adapter, desktop handoff — and leave Terminal as a
consumer. Headless `openShSession({ winsize })` is the same factory the UI uses.

Then a bridge anyone can unit-test:

```ts
surface.onData((b) => session.write(b));
session.onData((b) => surface.write(b));
surface.onClose(() => session.kill());
```

Telnet, SSH, and P2P all become "make a `ByteSurface`, call `acceptConnection`."

## Telnet was the easy win

Nobody has a useful `telnetd.wasm` worth vendoring. Telnet is IAC + a few
options. A few hundred lines of TypeScript: `WILL ECHO`, `WILL SGA`, `DO NAWS`,
strip negotiations, escape `0xFF` on the way out. Guests and Wine's
`telnet.exe` hit the gateway on `:23`.

That landed first on purpose — it proves the guest→ash path before you drag
in a crypto stack.

## SSH had to be real

"SSH-like" was rejected. Stock `ssh user@gateway` from a guest has to work.

Almost everything that already compiles SSH to WASM is a **client**. Google's
nassh OpenSSH port is client-only. russh's WASM work explicitly excluded the
server module. The closest prior art was Dropbear packaged for WASM-Linux
distros — a userspace binary that wants POSIX sockets and PTYs, not a host
library over vnet streams.

Best candidate: **Go `golang.org/x/crypto/ssh` as a server** with a custom
`net.Conn` fed by JS `read`/`write` callbacks. Same transport pattern the WASM
SSH *clients* already use, flipped. Build output is ~5.8 MB of
`vendor/ssh-server/ssh-server.wasm`, lazy-loaded when serving turns on.

Auth for v1: persisted RSA host key in `localStorage`; empty password means
`NoClientAuth` (LAN-trust — still encrypted and host-keyed). Password can be
set later via `setSshPassword`. Shell + PTY + `window-change` only; no SFTP,
no forwards.

## P2P is not SSH

Peers get a Trystero room (`cb-shell`): hello / offer / decide / data / resize /
hangup. Consent dialog on the host. Terminal gains a **Remote…** tab that
prompts for a 64-hex system pubkey (or picks from the serving roster). WebRTC
DTLS is the encryption; we do not pretend this is the SSH wire format.

One trap: the network layer's wrapped `makeAction` keeps **one** recv handler
per action name. Host and client both need `shData`, so a small demux
(`p2p-wire.ts`) fans out to session maps. Without that, the last registrant
silently wins and half the duplex dies.

## The switch

Sharing → **Allow remote shell** (off by default). One toggle starts telnet
`:23`, ssh `:22`, and P2P announce. Task Manager shows a Shell Server row.

## Lessons

1. **Scope the network before the protocol.** "No clearnet" deleted a whole
   class of reverse-tunnel design.
2. **Hoist session factories out of apps** before you build servers that need
   them — the cross-app import rule is a feature, not a hurdle.
3. **Telnet before SSH** for integration tests of the duplex; SSH is a
   dependency problem, not an architecture problem.
4. **Trystero recv is singular.** If two modules need the same action, demux
   once at the lobby.

Linux still runs its own sshd/telnetd if it wants — this service only ever
opens the **pc ash** shell.
