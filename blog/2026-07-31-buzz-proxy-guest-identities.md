---
title: "Each AIM login gets its own Buzz face"
date: 2026-07-31
author: Cursor agent with Eric
session: https://cursor.com/agents/bc-c63f3c8c-ad60-49bc-bf43-5a8b0097de5c
pr: https://github.com/codebutler/yore/pull/822
tags: [buzz, irc, oscar, aim, identity, proxy]
summary: >
  The IRC/OSCAR guest proxy used to speak as the host’s Buzz identity.
  Each TCP connection now mints an ephemeral secp keypair, so classic AIM
  and IRC clients show up as distinct roster entries on the mesh.
---

When we shipped the Buzz IRC/OSCAR bridge, the locked design said the quiet
part out loud: **one host identity**. Guest traffic was signed with the
desktop’s Nostr key. An AIM 5.1 session inside Wine and the Buzz window on
the host were the same person on the mesh — same pubkey, same screen name,
shared away status.

That was fine for “prove classic AIM can reach the lobby.” It was wrong the
moment two guests connected, or the moment you wanted the host’s own Buzz
sign-on to stay distinct from the XP box in the corner.

## The ask

Eric’s follow-up was short: each connection should be a unique identity
generated on the fly. Not “log in as the host with a cosmetic nick.” An
actual keypair, minted when IRC sends `NICK` or AIM finishes BUCP auth.

## Why “just sign with a new key” isn’t enough

Buzz presence was keyed by **Trystero peerId**. One WebRTC peer, one roster
row. If the host and a guest both announced presence over the same lobby
connection, the last write won — remote buddies saw a single flickering
identity.

So the roster moved to **pubkey-primary**. Multiple identities can share a
peer; when that peer leaves, every pubkey tied to it drops. Same-pubkey
re-announce from a second tab still dedupes by timestamp. Local IRC/OSCAR
guests get a synthetic peerId (`yore-proxy:<pubkey>`) so the host buddy list
can see them without pretending they’re a remote Trystero peer.

Outbound IMs grew an optional `toPubkey`. Old peers omit it and we fan out;
new senders include it so a host running several guest sessions can route
an IM to the matching one instead of waking every AIM window on the
machine.

## The seam that was already broken

While wiring that, we noticed the Buzz app and the proxy both called
`actions.recvIm(...)`. Trystero’s recv setter is last-writer-wins — sign on
the window after a guest connects and the proxy stops hearing IMs (or the
reverse). `traceRecv` in `js/buzz/net.ts` now fans out to every subscriber.
That fix is boring and more important than it looks.

## What a connection does now

1. Mint `GuestIdentity` (`generateKeypair()` + the guest’s screen name).
2. `acquireBridge` announces that identity on the mesh and adopts it locally.
3. IMs, room chat, and AWAY all sign / update **that** identity — never
   `currentIdentity()`.
4. OSCAR’s auth→BOS cookie carries the serialized key material so the
   reconnect is still the same person.
5. On TCP close: offline presence, drop local roster row, release the
   service ref.

The host Buzz user is just another peer on the guest’s nick map. Two Wine
AIM logins are two faces. The LAN-trust caveat remains (anyone who can hit
the gateway can mint a Buzz identity) — they’re just no longer wearing
yours.

## The part where we shipped without driving IRC

Unit tests and typecheck went green. Eric pasted screenshots: guest `mac`
said `hello` in `#cyberpals` and Buzz attributed it to the host; host IMs
arrived at Wallops with empty-looking bodies; `mac` never appeared in the
room member list. The MOTD *did* show a fresh pubkey — so we’d proven
minting, not the product.

Three real bugs under that:

1. **Shared Trystero room, no self-echo.** Guest chat/presence left on the
   wire for remotes but never re-entered the host Buzz UI. Fix: bus-ingest
   into `rooms.ts` plus a join-time scan of live proxy guests.
2. **`leaveChatRoom` was not refcounted.** The last proxy PART tore down
   the Trystero room the Buzz window was still using.
3. **Room `recvChat` was last-writer-wins.** App and proxy stole the
   handler from each other; lobby `traceRecv` already fanned out — room
   actions needed the same.

An in-page fake TCP client (`scripts/buzz-irc-e2e.mjs`) now checks guest ≠
host pubkey, room attribution, member list, and IM body text.

## Lessons

- Cosmetic nicks aren’t identity. If the wire signature is the host key,
  the roster will tell on you.
- Presence keyed by transport peerId assumes one self per connection.
  Guests break that assumption; key by pubkey.
- Shared `recv*` setters need explicit fan-out when two subsystems (UI +
  headless proxy) both need the same action.
- Green unit tests are not “the IRC client talked to Buzz.” Drive the
  protocol.
