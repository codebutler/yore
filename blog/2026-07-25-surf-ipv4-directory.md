---
title: "Surf on IPv4, with a directory when Host is just an IP"
date: 2026-07-25T22:05:22Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-406dd65e-1072-4e10-9543-8bab15dd1c25
pr: https://github.com/codebutler/yore/pull/766
tags: [networking, ipv4, vnet, surf, net-web, dns]
summary: >
  Gateway :80 now listens on IPv4 too; unknown or IP Host headers get a
  dual-stack Surf directory instead of a terse 400.
---

cb6 gave guests a clean path to peer Surf sites — `http://alice-<key>.surf.internal/`
resolves to an AAAA under `fdcb:0000:0009::/48`, the wan0 TUN diverts it, and the
Server plugin turns HTTP into a Trystero `webReq`. That story is IPv6-shaped on
purpose. What it left on the table was the boring URL everyone types first:

```
curl http://10.0.2.1/
```

Yesterday that was nothing. Today it's a directory.

## Two listens, one handler

The trap was assuming `proxy.listen: [{ port: 80 }]` would somehow grow an IPv4
socket. It doesn't. That field only feeds the cb6 divert table — SYN to a sink
prefix, never `stack.tcp.listen`. Gateway services (9P :564, /Ctl :1024) already
had a different seam: `registerService` in `js/vnet/services.ts`.

So Surf HTTP now registers there too. Same `handleConnection`, two accept paths:

- **cb6** — dest IPv6 carries a truncated key hint; Host must `matches()` it
- **gateway :80** — IPv4 `10.0.2.1` and the LAN ULA; Host alone selects the peer

DNS grew an A record for the same labels, pointed at the gateway. Happy Eyeballs
can try v4 (vhost on :80) or v6 (cb6 divert) for one hostname. The zone apex
`surf.internal` answers both stacks onto the gateway so the directory has a name
as well as an address.

## Bad Host used to be a brick wall

Hitting a cb6 literal — or `10.0.2.1` — sent `Host: [fdcb:…]` / `Host: 10.0.2.1`.
The plugin couldn't recover a 32-hex key from that, so it returned
`400 Bad Host: use name-<fullkey>.surf.internal`. Correct, and useless.

The new default: if Host is missing, looks like an IP, or otherwise isn't a
routable peer name, serve a page of every lobby hostname (plus self), each with
its clickable `name-<key>.surf.internal` link **and** both address families
listed — IPv4 always the gateway, IPv6 the peer's cb6 address.

![Surf directory page listing den-box-01, alice, and cafe with IPv4 gateway and per-peer IPv6](./assets/surf-ipv4-directory/directory.png)

## Headless tax

The first `bun test` of the directory path exploded because `proxy.ts` statically
imported `net-web/index`, which pulls `bootstrap` → `network` → `keyboard`, and
`keyboard` touches `window` at module load. The fix wasn't a jsdom polyfill — it
was lazy-importing the façade only when we actually need the roster or a peer
fetch. Directory answers stay a pure HTML builder plus HTTP framing.

## The ENOENT that Publish "fixed"

Separately: a fresh Serving-on profile still 404'd every `GET /` until you opened
Weave and hit Publish. Net-web serves `/Home/Library/Web/Public`, not
`/Home/Site`. We had added an `ensurePublicIndex` heal — and it still no-oped
in practice, because `mkdir` is **not** recursive. VFS init creates
`/Home/Library`; Public needs `/Web` in the middle. Weave already had a local
`mkdirp`. Our seed did a single `mkdir(PUBLIC_ROOT)`, swallowed the failure,
then `write` also failed. Worse, `host.ts` cached that soft failure as
"Public is ready," so every later request skipped the heal forever.

Fix: mkdirp the Public path (same segment loop Weave uses), only cache a
successful seed, and seed Site before Public on first boot so the deploy copy
is the real starter page — not a thin fallback that blocked the Site copy.

## Lessons

1. **`proxy.listen` is not `tcp.listen`.** IPv4 host services still go through
   `registerService`; divert and gateway sockets are different animals.
2. **A + AAAA for the same name is how dual-stack feels boring.** Point A at the
   gateway, keep AAAA on cb6, share one HTTP handler.
3. **Prefer a directory over a cryptic 400** when the guest clearly meant "show
   me what's here" — especially on a bare IP Host.
4. **`mkdir` ≠ `mkdir -p`.** A heal that swallows ENOENT and then caches
   success is how "Publish fixes it" becomes the real bootstrap path.
