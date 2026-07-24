# Chirp → real Nostr client (full NDK) — design

**Status:** draft, awaiting approval  
**Date:** 2026-07-24  
**App id:** `chirp` · **Scheme:** `chirp:` · **Category:** `internet`  
**Supersedes (for Chirp networking + identity crypto):**  
`docs/superpowers/specs/2026-06-21-chirp-design.md` §§1–5, §9 (mesh feed, Ed25519 events, peer “be a relay”)

Chirp stops inventing a parallel social protocol on Trystero and becomes a
**real Nostr client** built on **full NDK** (`@nostr-dev-kit/ndk` + the cache /
session packages we need). The desktop UI (toolkit window, tray, compose,
tabs) stays; the wire, identity curve, and storage model change.

pc is a toy: **no backwards compatibility.** Old Chirp IndexedDB, Ed25519
identities, and mesh-feed events are wiped or ignored. Volume is irrelevant.

---

## 0. Locked decisions (from research)

1. **pc’s user identity becomes a Nostr identity** — one secp256k1 keypair
   (BIP-340 Schnorr). Ed25519 + X25519 as the system identity go away.
2. **Chirp speaks Nostr over relays via full NDK**, not Trystero `cb-feed`.
3. **Trystero stays** for live P2P (Buzz, collab, games, Wire, Mail-as-built,
   net-fs/web, dial-up). Signaling already uses ephemeral Nostr keys;
   app payload signatures switch to the new identity curve where they sign.
4. **No dual-key / bridge / dual-sign epoch.** One crypto system.
5. **Vendor NDK** (and its deps) under `vendor/` — no CDN, COEP-safe.
6. **UI stays Chirp.** NDK owns protocol + relay + cache; Solid/toolkit owns
   chrome. Do not adopt NDK’s React/Svelte packages.

---

## 1. Why this shape

The 2026-06-21 Chirp design borrowed Nostr’s *data model* but kept Ed25519 and
a WebRTC mesh. That left the hard problem unsolved: offline delivery needs
always-on store-and-forward. Chirp’s “be a relay” peer was a toy stand-in for
real relays.

Public Nostr relays already are that bus. Trystero already proves this browser
can open `wss://` to them under COOP/COEP (signaling). Using the same network
for *content*, with the same curve every other Nostr client uses, makes Chirp
interoperable (Damus, Primal, …) instead of a walled mesh diary.

NDK is the high-level toolkit that already implements relay pools, outbox
(NIP-65), subscriptions, signers, profile/follow session helpers, and pluggable
cache — i.e. the product plumbing Chirp would otherwise re-build on top of
`nostr-tools`.

---

## 2. Architecture spine

```
┌──────────── js/apps/chirp/ (toolkit UI) ─────────────┐
│  view / store signals / tray / compose / tabs        │
└───────────────────────┬──────────────────────────────┘
                        │ thin adapters
┌───────────────────────▼──────────────────────────────┐
│  js/chirp/  — Chirp service façade                   │
│  net.ts → NDK (subscribe, publish, react, follow)    │
│  store.ts → NDK cache + small Chirp UI indexes       │
│  media.ts → Blossom / URL attachments                │
│  lists.ts → mute/block (+ publish NIP-51 where apt)  │
└───────────────────────┬──────────────────────────────┘
                        │
┌───────────────────────▼──────────────────────────────┐
│  vendor/ndk/  — @nostr-dev-kit/ndk (+ cache, …)      │
│  relays (explicit + outbox)                          │
└──────────────────────────────────────────────────────┘

js/identity.ts  →  secp256k1 secret (nsec) / pubkey (npub hex)
                   NDKPrivateKeySigner (or thin wrapper)

Trystero (unchanged role)  →  Buzz, collab, games, Wire, Mail, …
                              payload sigs use new identity where applicable
```

- **App:** `js/apps/chirp/` — singleton toolkit window; no Trystero imports.
- **Service:** `js/chirp/` — only Chirp module that touches NDK.
- **Shared Nostr/NDK bootstrap (optional hoist):** if Buzz/Mail later want
  Nostr DMs, a thin `js/nostr/` (NDK singleton + signer from identity) is
  fine; v1 may keep the NDK instance inside `js/chirp/` and re-export later.
- **Identity:** `js/identity.ts` is the single source of the secp key;
  Chirp does not mint a second key.

---

## 3. Identity (platform-wide)

### 3.1 New record shape

Replace Ed25519 + X25519 with one Nostr key:

```
{
  nostrPrivKey: Uint8Array(32),   // or hex / nip49-encrypted at rest later
  nostrPubkey: string,            // 64-hex (x-only)
  screenName: string | null,      // display convenience; kind:0 is source of truth on network
  profile: string,                // local draft / fallback; prefer kind:0
  prefs: { … },
  createdTs: number
}
```

Export helpers: `npub` / `nsec` (bech32) for copy/import. Optional later:
NIP-49 encrypted secret at rest; v1 may store raw in IndexedDB like today
(same trust model as current PKCS8 blobs).

### 3.2 Crypto API surface

- Sign/verify Nostr events via NDK / `nostr-tools` (noble secp under the hood).
- **SubtleCrypto Ed25519/X25519 removed** from identity.
- Apps that did Ed25519 sign/verify (Buzz, Mail, Beacon, Wire, collab invites,
  Chirp-old) switch to Schnorr over a canonical payload **or** (Chirp) full
  NIP-01 events. Toy rule: break old transcripts; no migration.

### 3.3 ECDH / sealed payloads (Buzz invites, etc.)

Nostr uses the same secp key for ECDH (NIP-44). Replace X25519
`encryptForPeer` / `decryptFromPeer` with NIP-44 (or NDK message helpers if
we pull `@nostr-dev-kit/messages` later). v1 of *this* Chirp epic only
requires identity + Chirp; Buzz/Mail crypto updates are a **follow-on commit
in the same program of work** before those apps ship on the new identity —
they cannot keep calling Ed25519 APIs that no longer exist.

### 3.4 Mail’s separate `cb-mail` Ed25519 identity

Delete. Mail uses system `js/identity.ts` only.

### 3.5 Screen name vs kind:0

- Local `screenName` remains for Buzz/boot chrome.
- Chirp profile tab edits **kind:0** (`name`, `about`, `picture`, `website`, …)
  via NDK and also mirrors `name` → `setScreenName` when the user saves.

---

## 4. NDK — what “full NDK” means here

### 4.1 Packages to vendor

Minimum:

| Package | Role |
|---------|------|
| `@nostr-dev-kit/ndk` | Core: pool, subscriptions, publish, outbox, signers, user/profile |
| `nostr-tools` | Transitive; also fine to use directly for bech32 / nip19 |
| Cache adapter | **`@nostr-dev-kit/cache-dexie`** (IndexedDB) *or* `cache-sqlite-wasm` — prefer Dexie for simpler vendoring unless SQLite worker proves necessary |
| `@noble/secp256k1` / `@noble/hashes` / `@scure/*` | Transitive via nostr-tools |

Pull in when needed (same epic if small, else follow-on):

| Package | Role |
|---------|------|
| `@nostr-dev-kit/sessions` | Multi-account / persisted follows session — use if it cleanly replaces hand-rolled follow list |
| `@nostr-dev-kit/sync` | NIP-77 negentropy — optional speedup, not required for v1 |
| Blossom client (NDK blossom or standalone) | Media upload/download |

**Do not vendor:** `@nostr-dev-kit/react`, `svelte`, `mobile`, wallet/zap packages
unless a later epic wants zaps.

### 4.2 Vendoring rules

Follow `.claude/rules/vendoring.md`: bun-bundle or checked-in package tree under
`vendor/ndk/` with `SOURCE.md` + `build.json` / `build.sh`. Static imports only.
Confirm WebSocket + any workers work under COEP `require-corp` (Trystero already
validated WS; WASM cache workers need CORP on their script/wasm URLs — same-origin
vendor paths are fine).

### 4.3 NDK singleton lifecycle

- Construct on Chirp `net.start()` (or first `ensureNostr()`), with
  `NDKPrivateKeySigner` from `identity`.
- `explicitRelayUrls`: a small curated default list (subset of well-known
  publics; document in code). User-editable relay list in Chirp Relay tab
  (replaces “be a relay”).
- Enable outbox model so publishes go to writer relays and reads use kind:10002
  where available.
- `ndk.connect()`; tear down subscriptions on Chirp `onQuit` / net stop.
- Dial-up / `ensureOnline()`: **not required for Chirp content** (relays ≠
  WebRTC). Optional: still call it if we want one “online” UX; or give Chirp
  its own “relays connected” status. Prefer **Chirp independent of Trystero
  online state** so reading Nostr works even when WebRTC probe fails.

---

## 5. Feature → NIP / NDK mapping

| Chirp UI | Nostr | NDK responsibility |
|----------|-------|--------------------|
| Compose post | kind **1** | `NDKEvent`, publish |
| Reply / thread | kind **1** + NIP-10 `e`/`p` tags | threading helpers / tag construction |
| Quote / repost | kind **6** / NIP-18 | event construction |
| Like | kind **7** (`+`) | reaction helper or manual |
| Profile view / edit | kind **0** | `ndk.getUser`, fetchProfile, publish replaceable |
| Following tab | filter `authors: following` kinds 1/6 | subscribe + session follows |
| Firehose | broad kind 1 subscription (bounded / WoT-later) | subscribe; **must** rate-limit / sample — public firehose is hostile |
| Follow / unfollow | kind **3** (or NIP-51 follow sets) | publish replaceable contact list |
| Mute | NIP-51 mute list | publish + local filter |
| Block | local reject + optional mute list | client-side; honest constraint unchanged |
| Lists | NIP-51 kindsets | map Chirp named lists → follow sets where possible |
| Mentions | `p` tags + `@` parse | publish tags; resolve npub/petname from follows + cache |
| Hashtags | `t` tags | publish + local/relay filter |
| Notifications | events that `p`-tag you (replies, mentions, reactions, reposts) | subscription `#p: [me]` |
| Search | NIP-50 if relay supports; else local cache search | graceful degrade |
| Media attach | URL in content and/or Blossom | upload → imeta / URL; drop hash+mreq mesh |
| Relay tab | relay list + connect status | replace peer-relay mode |
| Tray badge | unread notifs | unchanged UX; source = notif subscription |

### 5.1 Firehose honesty

A global kind:1 firehose on public relays is spam-heavy. v1 options (pick in
implementation, document in UI):

- **A.** Firehose = “network sample” (limit, recent only, optional mute hellthreads).
- **B.** Firehose tab → rename to **Network** and default to follows +
  notifications discovery; keep a throttled public stream behind an explicit
  toggle.

Prefer **B** if first paints are unusable on public relays.

### 5.2 Media

Remove Trystero `mreq`/`mresp` and content-hash blob exchange.

v1 minimum: attach **https URL** or data already on a Blossom server; store
`imeta` tags per NIP-92 when practical.

v1 target: Blossom upload from VFS/file picker (vendor a small Blossom client).
Until Blossom lands, image attach can resize locally, upload to a configured
Blossom server, or refuse with a clear dialog.

### 5.3 “Be a relay”

**Deleted.** The Relay tab becomes: list relays, add/remove `wss://` URLs,
connection state, maybe NIP-11 info. No IndexedDB `relay` / `rmedia` aggregate
stores.

---

## 6. What happens to `js/chirp/` modules

| Module | Fate |
|--------|------|
| `protocol.ts` | **Replace.** No custom `{v,id,kind:string,author,sig}` envelope. Mentions/hashtag **parsing for UI** may remain as pure helpers; signing/id/canonicalize Ed25519 code goes away. |
| `net.ts` | **Rewrite** around NDK (subscribe/publish/react/follow/notif). |
| `store.ts` | **Shrink.** Prefer NDK cache as source of truth; keep thin UI indexes (thread nesting, notif last-read) in IDB or memory. Drop `mine`/`seen`/`relay`/`rmedia` mesh schema (bump DB name or version and wipe). |
| `lists.ts` | Keep VFS paths for local-only prefs if useful; sync follows/mutes to kind 3 / NIP-51. |
| `media.ts` | Reorient to resize + Blossom/URL; delete mesh fetch. |
| `interactions.ts` / `notifications.ts` | Adapt to NIP-25 / `#p` semantics; keep pure helpers where still valid. |

App layer (`js/apps/chirp/view.ts`, `store.ts`) keeps tab structure; swap data
wiring from mesh callbacks to NDK-backed store methods.

---

## 7. Trystero — keep / drop

| System | Trystero? |
|--------|-----------|
| Chirp content | **No** — NDK + relays |
| Buzz, collab, DOOM, Chopper, Wire, Mail, net-fs, net-web | **Yes** — unchanged role |
| Dial-up / TURN / `getTrystero()` | **Yes** — for those apps |
| Trystero’s ephemeral Nostr signaling keys | **Unrelated** to user identity; leave alone |

Signing on Trystero *payloads* (Buzz messages, collab host proofs, etc.) must
use the new secp identity APIs once Ed25519 is removed — separate from Chirp’s
relay work but **same identity epic**.

---

## 8. URL schemes & interop

- Keep `chirp:user?pk=<64-hex>`; also accept `npub…` (`chirp:user?npub=` or
  bare npub parse).
- Optional: handle `nostr:` links (NIP-21) via `url-schemes.js` → Chirp
  profile/note.
- Deep-link a note: `chirp:note?id=<hex|nevent>` → thread view.

---

## 9. Security & privacy (toy-honest)

- `nsec` in IDB is as sensitive as today’s private key — export UI must warn.
- Publishing to public relays is **world-readable**; document in help.
- Mute/block remain client-side filters, not network exclusion.
- Do not reuse Trystero signaling keys as the user identity.

---

## 10. Out of scope (v1)

- Zaps / wallets / NIP-60.
- NIP-07 extension signer (optional later; we are the signer).
- Replacing Buzz/Mail with NIP-17 DMs (future epic).
- Running a relay inside pc.
- Preserving old Chirp mesh history.
- NDK React/Svelte UI kits.

---

## 11. Implementation phases

### Phase 0 — Identity secp cutover
- Rewrite `js/identity.ts` (+ storage) for Nostr key.
- Update every Ed25519 sign/verify call site (Buzz, Mail, Beacon, Wire,
  collab, tests) to secp/NIP-compatible helpers.
- Wipe or version-bump identity IDB; Mail drops secondary key store.
- Boot + Buzz smoke still work on Trystero with new sigs.

### Phase 1 — Vendor NDK
- `vendor/ndk/` build + SOURCE.md; bun-test a connect/publish/subscribe
  smoke against a public relay (or mock WS in unit tests for CI without
  network — integration smoke may be PR-preview-only).

### Phase 2 — Chirp on NDK (read + profile)
- Following feed + profile fetch/render; Relay tab = relay list.
- Delete mesh net path and peer-relay stores.

### Phase 3 — Chirp write path
- Compose kind:1, replies, likes, reposts, kind:0 edit, kind:3 follows.
- Notifications via `#p`; tray wiring.

### Phase 4 — Media + polish
- Blossom or URL media; hashtag/search degrade paths; NIP-21 links;
  Firehose policy (§5.1); help.md rewrite.

Each phase is shippable; Phase 0 can land before Chirp UI changes if needed so
the rest of the desktop isn’t mid-migration.

---

## 12. Testing

- **bun test:** identity bech32 round-trip; pure mention/hashtag helpers;
  NDK event construction helpers with mocked signer (no network).
- **Playwright:** compose → publish (mock relay or `?mocknostr=1` test double
  injecting events into the façade); follow filters Following; reply opens
  thread; like; profile edit; relay add/remove; tray on notif.
- **PR preview:** real relay publish/subscribe smoke (sandbox may allow WS
  to public relays — confirm; if not, preview-only checklist).
- Four CI gates green.

---

## 13. Docs / help to update

- `js/apps/chirp/help.md` — Nostr client, relays, npub/nsec, public-by-default.
- `CLAUDE.md` App SDK / identity bullets — secp Nostr identity; Chirp via NDK.
- Mark 2026-06-21 Chirp design §§ on mesh/Ed25519 as superseded by this doc.
- Vendoring note for NDK in `.claude/rules/vendoring.md`.

---

## 14. Open questions (resolve before Phase 2 coding)

1. **Firehose policy:** §5.1 A vs B?
2. **Cache adapter:** Dexie vs sqlite-wasm?
3. **Default relay list:** which 4–8 URLs, and do we ship a “pc-friendly”
   relay preference?
4. **Blossom in v1 or URL-only?**
5. **NDK singleton hoist (`js/nostr/`) in Phase 1 vs Chirp-private until
   another app needs it?**

---

## 15. Success criteria

- Same pc user pubkey verifies on a stock Nostr client for kind:0 / kind:1.
- Chirp Following + compose + reply + like + profile work against public relays
  with no Trystero room for feed.
- Trystero-based apps still connect and exchange messages after the identity
  cutover.
- No Ed25519 left in `js/identity.ts`; no Chirp mesh `cb-feed` code path.
