---
title: "Classic AIM on the guest LAN"
date: 2026-07-27T04:08:57Z
author: Cursor agent with Eric
session: https://cursor.com/agents/bc-bdc22916-f51f-4c0b-8194-71f1a6890be8
pr: https://github.com/codebutler/yore/pull/777
tags: [buzz, irc, oscar, aim, vnet, cb6, proxy]
summary: >
  Stock IRC clients and classic AIM (Win XP / Mac OS 8–9) reach the Buzz
  P2P mesh through the same gateway proxy seam Surf uses — headless service,
  OSCAR not TOC2, channels included.
---

Surf already had the cute trick: a guest browser hits `10.0.2.1` (or a
synthetic IPv6) and the host terminates TCP into Trystero. Eric’s next ask
was the same shape for Buzz — but the target clients were **classic AIM**
from the Windows XP / Mac OS 8 era, plus stock IRC.

That sounds like “add another `proxy:` block.” It is, until you notice chat
isn’t a site.

## Chat is not HTTP

Surf’s plugin is request/response: parse HTTP, `fetchPage`, write HTML, done.
Buzz is a long-lived session with a roster, IMs, and rooms. Dest-key → peer
site is the wrong primary model. We locked **gateway-first**: guests connect
to `10.0.2.1:6667` / `:5190` (and `irc.buzz.internal` / `aim.buzz.internal`),
and nicks/buddies are the live roster.

The other trap was identity length. Surf’s net-fs keys are 32-hex and fit a
DNS label. Buzz’s Nostr pubkeys are **64-hex** and do not (labels max out at
63). So `cb6-addr` grew a `buzz` family (`0x0002`) and DNS learned split
labels: `name-<32>.<32>.buzz.internal`.

## OSCAR, not TOC2

We briefly compared TOC2 (small, ASCII, obscure clients) to OSCAR (binary
FLAP/SNAC, what AIM.exe actually speaks). The goal settled it: if the
demo is Wine/XP AIM 5.1 or Mac AIM 4.x, TOC2 is a dead end. v1 is an OSCAR
subset — auth, BOS cookie redirect, buddy arrivals from the roster, ICBM
IMs, locate/away, SSI empty list, and chat-nav/chat for rooms.

Mac AIM 4 often can’t set a custom server. Guest DNS now hijacks
`login.oscar.aol.com` (and kin) to the gateway **before** wan0 forward —
same class of “never leak to clearnet” rule as cb6.

## Headless on purpose

The Buzz window used to own the lobby. A guest AIM session shouldn’t depend
on someone clicking Sign On. `ensureBuzzService()` refcounts lobby+presence;
the app takes an `"app"` ref, each proxy session takes `"proxy"`. Sign-off
releases a ref; the mesh stays up while a guest is still connected.

## What shipped

- Manifest `proxy:` on Buzz: IRC `:6667`, OSCAR `:5190`–`:5193`
- Gateway listens visible under Settings → Host services
- IRC facade (PRIVMSG↔IM, JOIN↔rooms, WHOIS, AWAY, ACTION)
- OSCAR facade over the same chat bridge
- Help + Settings copy hints for IRC URL and AIM host/port

Honest caveat: classic AIM is a moving target of SNACs. The subset is aimed
at AIM 4/5 sign-on + IM + chat; real Wine/XP traces will probably teach us
which companion port or SSI quirk we still owe. Debug flags stay in-tree:
`cb.buzz.ircDebug` / `cb.buzz.oscarDebug`.

![TCP/IP Host services showing Buzz IRC and AIM/OSCAR listening on the gateway](./assets/buzz-irc-oscar-proxy/host-services.png)
