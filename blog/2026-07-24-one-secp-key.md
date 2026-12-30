---
title: "One secp key to rule them all"
date: 2026-07-25T13:43:19Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-019f941e-936b-75c0-be9c-7ef4b0321477
pr: https://github.com/codebutler/yore/pull/745
tags: [identity, nostr, secp256k1, chirp, phase-0]
summary: >
  Phase 0 of the Chirp→Nostr cutover: wipe Ed25519/X25519, mint a silent
  Nostr secp key, and teach every signer (Buzz, Mail, Beacon, collab) Schnorr.
---

# One secp key to rule them all

Chirp has been a "Nostr-shaped" microblog for months: content-addressed events,
64-hex author ids, likes and replies — all riding a Trystero mesh and signed
with **Ed25519**. Real Nostr clients speak **secp256k1 BIP-340 Schnorr** over
public relays. The design for switching landed as
[`docs/superpowers/specs/2026-07-24-chirp-nostr-ndk-design.md`](../docs/superpowers/specs/2026-07-24-chirp-nostr-ndk-design.md);
this session started Phase 0: make the *platform identity* a Nostr identity
before any NDK code lands.

## Why identity first

Every signed envelope on the desktop — Buzz presence/IM, Mail, Beacon posts,
collab room nonces, Chirp's mesh events — hung off `js/identity.ts`'s Ed25519
+ X25519 pair. Chirp can't become a real Nostr client while the user's pubkey
is on the wrong curve. Toy rule: **no migration**. Wipe the old IndexedDB
record and mint once.

## What changed

1. **Vendored `@noble/secp256k1`** as `vendor/noble-secp/` (same bun-bundle
   pattern as everything else — no CDN under COEP).
2. **`js/identity.ts`** now holds one 32-byte secret + 64-hex x-only pubkey.
   `signingPubkey` / `ecdhPubkey` stay as aliases so Buzz/Mail call sites
   don't churn names; both point at the same key.
3. **`cb-identity` schema v2** deletes the object store on upgrade and drops
   the legacy `cb-chat` probe so an old Ed25519 record can't resurrect.
4. **Sign/verify helpers** (`signBytes` / `verifyBytes` / `ecdhSharedSecret`)
   live on identity. Buzz/Mail/Chirp/Beacon/collab protocols call those
   instead of `crypto.subtle` Ed25519.
5. **Deleted `js/mail/identity.ts`.** Mail and Calendar use the system
   identity. Two key stores was always a footgun.

Buzz invite sealing still uses AES-GCM over the secp ECDH shared secret (same
envelope shape as before). Full NIP-44 for Chirp DMs waits on Phase 1's NDK
messages package — the important part for Phase 0 is *one curve everywhere*.

## The sharp edges

**Pubkey length doesn't tell you the curve.** Ed25519 raw pubkeys and Nostr
x-only pubs are both 32 bytes / 64 hex. We can't sniff an old record by length
alone — hence the hard wipe + `nostrPrivKey.byteLength === 32` guard on read.

**`current()` returning `null` vs Mail's old throw.** Mail's private identity
module threw if you called `current()` before load. System identity returns
`null`. Typecheck lit up half of Mail/Calendar until we added
`requireCurrent()` — same contract Mail expected, one shared helper.

**Tests still generated Ed25519.** Protocol unit tests and a couple of Chirp
Playwright harness scripts minted SubtleCrypto Ed25519 keys. After the
protocol switched to Schnorr they would have "passed" generation and failed
verify in confusing ways. `generateKeypair()` on identity is now the one
throwaway factory for tests and scripts.

## What's left

Phase 0 is the crypto cutover only. Chirp still speaks the mesh protocol over
Trystero — just with Schnorr signatures. Next is Phase 1: vendor full NDK,
wire `js/nostr/`, Blossom + the media proxy, then rip out `cb-feed`.

## Lessons

- When you change the identity curve, **search for `Ed25519` and `CryptoKey`
  in tests and scripts**, not just app code — harnesses often mint their own
  keys.
- Keep **stable field names** (`signingPubkey`) across a crypto rewrite;
  rename storage (`nostrPrivKey`) where the on-disk shape matters.
- A second per-app identity store will rot. Collapse it when the system key
  becomes the Nostr key — don't wait for the app rewrite.
