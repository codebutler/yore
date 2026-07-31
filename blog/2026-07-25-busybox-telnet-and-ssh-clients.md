---
title: "telnet and ssh from the pc shell"
date: 2026-07-25T21:56:51Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-aee60d9f-7250-48af-b1a5-e4923d0f861c
tags: [wasm, wasi, busybox, telnet, ssh, networking, terminal]
summary: >
  The shell-server landed telnetd/sshd on the vnet gateway, but ash only had
  awk/grep/sed/vi — no way to dial in. BusyBox telnet now rides the curl net
  bridge; ssh is a Go x/crypto/ssh client. The surprise was a hardcoded dup2
  onto fd 3 that can't alias a bridged socket.
---

A sibling session stood up remote access to the pc ash shell — real telnet on
vnet `:23`, OpenSSH-compatible sshd on `:22`, P2P Remote tabs. The try-it
instructions said `telnet <gateway>` and `ssh user@gateway`. Ash couldn't do
either. Its BusyBox binary only shipped `awk` / `grep` / `sed` / `vi`.

## Telnet is a config flag — until it isn't

BusyBox has a telnet client. The WASI net bridge from the curl work is
tool-agnostic: wrap `socket`/`connect`/`read`/`write`/`poll`, marshal into
`cb.sock_*`, done. wasi-sdk's GitHub release was reachable this time (it
wasn't when curl shipped), so a busybox rebuild was finally possible.

Turning on `CONFIG_TELNET` + TTYPE/AUTOLOGIN/WIDTH, linking shared
`cb_net.c`, updating the import check — that part was mechanical. The first
mock session connected, then died:

```
telnet: can't duplicate file descriptor: Bad file descriptor
```

BusyBox telnet does this after `connect()`:

```c
enum { netfd = 3 };
xmove_fd(create_and_connect_stream_or_die(host, port), netfd);
```

`xmove_fd` is `dup2(sock, 3); close(sock)`. Our bridged sockets live at fd
≥ 700. WASI `dup2` is `fd_renumber` — it only knows about real WASI file
fds. It can't alias a virtual socket onto slot 3. And even if it could, our
`is_sock()` check only recognizes the high range, so fd 3 would stop being
a socket.

The fix is a three-line patch: keep the real socket fd. No `xmove_fd`.
`wasi-compat/telnet-no-xmove-fd.patch`.

## Mixed poll

curl's event loop polls sockets only. Telnet polls **stdin and the net fd
together**. The original `__wrap_poll` parked forever on the first socket —
stdin starved. The mixed path now slice-waits (50ms socket parks) and
nonblocking-probes both sides each wake. Socket-only callers (curl) keep
the old fast path.

Also: BusyBox uses `read()`/`write()` on the connected socket, not
`send()`/`recv()`. curl used the latter. Wrapping `read`/`write` for the
socket range was the other missing piece.

## SSH is not a BusyBox applet

There is no `CONFIG_SSH` in BusyBox. Dropbear's `dbclient` is the usual
companion, but a WASI port wants `vfork`/`pipe`/`exec`/`crypt`/`getpass` and
a week. The shell-server already vendors Go `x/crypto/ssh` as wasm for the
**server**. The client is the same shape the other way: JS dials via
`vnet.hostConnect`, hands the duplex to Go, bridges PTY stdio to the
terminal.

`ssh` registers as a host command (ash + JS shell), not a WASI applet —
interactive sessions need the terminal's stdin sink swap, which the spawn
path already gives host commands.

## Try it

1. Sharing → **Allow remote shell**
2. In Terminal (ash): `telnet 10.0.2.2` or `ssh user@10.0.2.2`
3. Or from a Machines guest that already has stock BusyBox telnet

## Lessons

- **Hardcoded fds assume a Linux fd table.** `enum { netfd = 3 }` is fine
  when sockets and files share one namespace. A bridged high-fd range breaks
  every `dup2`-to-low-fd pattern — patch the applet, don't fake renumber.
- **`read`/`write` vs `send`/`recv`.** curl and BusyBox disagree about which
  syscall talks to a connected stream. Wrap both.
- **Know when the ecosystem answer isn't the BusyBox flag.** Telnet was a
  config bit. SSH needed a different binary. Shipping "telnet works, ssh is
  Go" beats shipping four half-ported Dropbear stubs.
