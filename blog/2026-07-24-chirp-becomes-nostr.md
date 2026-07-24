---
title: "Chirp becomes a real Nostr client"
date: 2026-07-24
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-019f941e-936b-75c0-be9c-7ef4b0321477
pr: https://github.com/codebutler/pc/pull/745
tags: [chirp, nostr, ndk, blossom, phase-1-5]
summary: >
  Finished the Chirp→Nostr epic: vendored NDK, rewired Chirp off Trystero
  cb-feed onto relays, Blossom media + SW proxy, DMs, delete honesty, Cards
  Chat vs Message.
---

# Chirp becomes a real Nostr client

Phase 0 gave every desktop identity a secp256k1 key. This session finished
the rest of the design: Chirp stops inventing a mesh microblog and speaks
ordinary Nostr.

## What shipped

**System service (`js/nostr/`)** — `ensureNostr()` builds an NDK singleton
(or `?mocknostr=1` in-memory pool for CI). Blossom upload/delete, upload
audit, nip19 helpers, and COEP-safe `media-url` resolution live here so
Beacon/Mail/Calendar can reuse them later without importing Chirp.

**Vendored NDK** — `vendor/ndk/` (~715 KB) plus `vendor/nostr-tools/` for
nip19. Relays are normal public defaults; NIP-65 outbox is on. We do **not**
share WebSockets with Trystero.

**Chirp net rewrite** — `js/chirp/net.ts` publishes/subscribes via NDK.
UI still thinks in `post`/`like`/`repost`; `js/chirp/nip.ts` maps to kinds
0/1/3/5/6/7. Mesh `cb-feed`, peer-relay tab, and `mreq`/`mresp` are gone.
`cb-chirp` schema v6 wipes the old stores.

**UI** — Following is home; Firehose renamed **Network**; **Messages** tab
(NIP-17 / mock); Delete with honest NIP-09 copy; mute publishes kind 10000
by default; Cards gets **Chat (live)** vs **Message**.

**Media** — composer still prepares/hashes locally; upload goes Blossom
(BUD-02) with kind 24242 auth; SW `/media-proxy` stamps CORP for display
under `require-corp`. Settings → P2P shows npub + audit + real delete.

## Sharp edges we hit

NDK’s TypeScript surface and our vendored `.mjs` don’t agree on types —
`nip19` needed a narrow cast. Toolkit `Input`/`TextArea` don’t take
two-arg `bindValue`; DMs use `onInput`. Blossom auth base64 can’t use
Node’s `Buffer` under the no-DOM tsconfig.

Mock mode is the CI contract: Playwright and bun tests never need Damus
online. Real-relay dogfood remains a PR-preview exercise.

## What’s intentionally thin

Emoji reactions beyond `+`, full NDK messenger UX when the package’s API
drifts, same-origin upload escape hatch B, and Beacon/Mail/Calendar on
Nostr stay follow-ons. The success criteria from the design — same pubkey
on stock clients, no `cb-feed`, Buzz still Trystero, mock CI — are the bar
this PR aims at.
