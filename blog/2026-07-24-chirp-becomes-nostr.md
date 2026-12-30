---
title: "Chirp becomes a real Nostr client"
date: 2026-07-25T13:43:19Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-019f941e-936b-75c0-be9c-7ef4b0321477
pr: https://github.com/codebutler/yore/pull/745
tags: [chirp, nostr, ndk, blossom, phase-0-5]
summary: >
  Finished the Chirp→Nostr epic through Phase 5: secp identity, vendored NDK,
  Chirp off Trystero cb-feed, Blossom + same-origin upload fallback, DMs,
  NIP-05/25/51/65/21, Buzz invites on NIP-44, mocknostr CI smoke.
---

# Chirp becomes a real Nostr client

Phase 0 gave every desktop identity a secp256k1 key. This session finished
the rest of the design: Chirp stops inventing a mesh microblog and speaks
ordinary Nostr — including the Phase 4/5 surfaces that were still thin after
the first cutover commit.

## What shipped

**System service (`js/nostr/`)** — `ensureNostr()` builds an NDK singleton
(or `?mocknostr=1` in-memory pool for CI). Blossom upload/delete, same-origin
`/media-upload` escape hatch when public hosts fail, upload audit, nip19 /
NIP-21 helpers, NIP-05 verify via the media proxy, and COEP-safe `media-url`
resolution live here so Beacon/Mail/Calendar can reuse them later without
importing Chirp.

**Vendored NDK + nostr-tools** — `vendor/ndk/` plus `vendor/nostr-tools/`
(nip19, nip44, nip05, nip21). Relays are normal public defaults; NIP-65
outbox is on. We do **not** share WebSockets with Trystero.

**Chirp net rewrite** — `js/chirp/net.ts` publishes/subscribes via NDK.
UI still thinks in `post`/`like`/`repost`; `js/chirp/nip.ts` maps to kinds
0/1/3/5/6/7/10000/10002/10003. Mesh `cb-feed`, peer-relay tab, and
`mreq`/`mresp` are gone. `cb-chirp` schema v6 wipes the old stores.

**UI** — Following is home; Firehose renamed **Network** (throttled sample);
**Messages** tab (NIP-17 / mock); **Bookmarks** tab (kind 10003); heart opens
a NIP-25 reaction picker; Delete with honest NIP-09 copy; mute publishes kind
10000 by default; NIP-05 field + verified badge; Cards gets **Chat (live)**
vs **Message**; `nostr:` / bech32 deep links open profiles and notes.

**Buzz** — peer invites encrypt with **NIP-44 v2** over the system secp key
(password rooms stay AES-GCM). Realtime IM/typing/rooms remain on Trystero.

**Media** — Blossom first; SW `/media-upload` + Cache API fallback; display
via `/media-proxy`. Settings → P2P shows npub, editable NIP-65 relays, audit
+ delete.

**CI** — bun tests cover nip mapping, NIP-44 round-trip, NIP-05 parse;
`scripts/chirp-smoke.mjs` drives compose/like/react/delete/Messages under
`?mocknostr=1`.

## Sharp edges we hit

NDK’s TypeScript surface and our vendored `.mjs` don’t agree on types —
`nip19`/`nip44` need narrow casts. Toolkit `Input`/`TextArea` don’t take
two-arg `bindValue`; DMs and settings use `onInput`. Blossom auth base64
can’t use Node’s `Buffer` under the no-DOM tsconfig. Same-origin media is
weaker interop by design — other clients won’t resolve `/media/<sha>` —
but it keeps attach working when public Blossom CORS fails.

## Intentionally later (out of this epic)

Beacon/Mail/Calendar on Nostr, zaps, nsec import/export UI, and pre-filled
suggested follows stay follow-ons per the design §12 / §13 “Later” list.
The success criteria — same pubkey on stock clients, no `cb-feed`, Buzz
still Trystero, mock CI — are the bar this PR meets.
