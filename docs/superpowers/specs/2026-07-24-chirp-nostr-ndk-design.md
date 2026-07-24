# Chirp → real Nostr client (full NDK) — design

**Status:** draft, awaiting approval  
**Date:** 2026-07-24 (rev 5)  
**App id:** `chirp` · **Scheme:** `chirp:` · **Category:** `internet`  
**Supersedes (for Chirp networking + identity crypto):**  
`docs/superpowers/specs/2026-06-21-chirp-design.md` §§1–5, §9 (mesh feed, Ed25519 events, peer “be a relay”)

Chirp stops inventing a parallel social protocol on Trystero and becomes a
**real Nostr client** built on **full NDK** (`@nostr-dev-kit/ndk` + cache /
session / messages packages). The desktop UI (toolkit window, tray, compose,
tabs) stays and **grows** with obvious Nostr capabilities (DMs, deletes,
NIP-05, …). The wire, identity curve, and storage model change.

pc is a toy: **no backwards compatibility.** Old Chirp IndexedDB, Ed25519
identities, and mesh-feed events are wiped or ignored. Volume is irrelevant.

---

## 0. Locked decisions

1. **pc’s user identity becomes a Nostr identity** — one secp256k1 keypair
   (BIP-340 Schnorr). Ed25519 + X25519 as the system identity go away.
2. **Chirp speaks Nostr over relays via full NDK**, not Trystero `cb-feed`.
3. **Buzz stays realtime on Trystero.** AIM-style presence, typing, IM, and
   chat rooms do **not** move to relays. Buzz is not replaced by Chirp DMs.
4. **Chirp gains DMs and other obvious Nostr client features** (see §5–§6) —
   encrypted DMs are a Chirp/Nostr surface, orthogonal to Buzz’s live mesh.
5. **Trystero stays** for all live P2P (Buzz, collab, games, Wire, net-fs/web,
   dial-up). App payload signatures switch to the new identity curve where
   they sign. Signaling’s ephemeral Nostr keys stay unrelated to user identity.
6. **No dual-key / bridge / dual-sign epoch.** One crypto system.
7. **Vendor full NDK** (and deps) under `vendor/` — no CDN, COEP-safe.
8. **Relays = Nostr standards only.** NDK outbox + NIP-65 (kind 10002). No
   peer “be a relay,” no pc-specific relay product, no custom discovery bus.
   Bootstrap from normal public defaults; users’ relay lists are ordinary
   Nostr relay lists.
9. **UI stays Chirp toolkit.** NDK owns protocol + relay + cache; Solid/toolkit
   owns chrome. Do not adopt NDK’s React/Svelte packages.
10. **Do not share WebSocket pools with Trystero.** Parallel relay connections
    are fine; neither library offers a clean shared-socket API.
11. **Other apps:** migrate only where Nostr fits without gutting the product
   (see §8). Calendar/Cards stay local-first with optional Nostr enrichment;
   Beacon/Mail are candidates; games/collab/Wire stay Trystero-only.
12. **Blind spots in §9 are requirements**, not footnotes — COEP/media,
    nsec onboarding, Buzz-vs-DM entry points, honest NIP-09 delete.

---

## 1. Why this shape

The 2026-06-21 Chirp design borrowed Nostr’s *data model* but kept Ed25519 and
a WebRTC mesh. That left offline delivery unsolved; “be a relay” was a toy
stand-in for real relays.

Public Nostr relays are that bus. Trystero already proves `wss://` works under
COOP/COEP (signaling). Using the same network for *Chirp content*, with the
same curve every other client uses, makes Chirp interoperable (Damus, Primal,
…) instead of a walled mesh diary.

**Buzz does not follow Chirp onto relays.** Realtime roster/typing/rooms need
WebRTC. Chirp DMs (NIP-17) are asynchronous, relay-stored, interoperable
private messages — a different product surface that Nostr clients expect
*inside* the social app.

NDK already implements relay pools, outbox (NIP-65), subscriptions, signers,
profiles/follows, and (via messages package) gift-wrapped DMs — the plumbing
Chirp would otherwise rebuild on `nostr-tools`.

---

## 2. Architecture spine

```
┌──────────── js/apps/chirp/ (toolkit UI) ─────────────┐
│  feeds · compose · profile · notifs · DMs · settings │
└───────────────────────┬──────────────────────────────┘
                        │ thin adapters
┌───────────────────────▼──────────────────────────────┐
│  js/chirp/  — Chirp service façade                   │
│  net.ts     → NDK subscribe / publish / react        │
│  dm.ts      → NDK messages (NIP-17 / NIP-44)         │
│  store.ts   → NDK cache + small UI indexes           │
│  media.ts   → Blossom / URL via COEP-safe pipeline   │
│  lists.ts   → mute/block + publish NIP-51            │
└───────────────────────┬──────────────────────────────┘
                        │
┌───────────────────────▼──────────────────────────────┐
│  js/nostr/ (hoisted) — NDK singleton + signer        │
│  vendor/ndk/         — full NDK + cache + messages   │
│  relays via NDK outbox + NIP-65 (no custom pool)     │
└──────────────────────────────────────────────────────┘

js/identity.ts  →  secp nsec / npub hex → NDKPrivateKeySigner

Trystero (realtime only)  →  Buzz, collab, games, Wire, net-fs/web, dial-up
                             (Mail stays Trystero until/unless §8 says otherwise)
```

- **App:** `js/apps/chirp/` — singleton toolkit window; no Trystero imports.
- **Service:** `js/chirp/` — Chirp’s NDK façade (including DMs).
- **Hoist:** `js/nostr/` — shared NDK + signer from identity (Chirp first
  consumer; Beacon/Mail/Calendar may reuse later).
- **Identity:** one secp key; Chirp does not mint a second key.
- **Buzz:** unchanged transport story (Trystero); only identity/sign/ECDH
  APIs update in the platform cutover.

---

## 3. Identity (platform-wide)

### 3.1 New record shape

Replace Ed25519 + X25519 with one Nostr key:

```
{
  nostrPrivKey: Uint8Array(32),   // or hex / nip49-encrypted at rest later
  nostrPubkey: string,            // 64-hex (x-only)
  screenName: string | null,      // display convenience; kind:0 is network truth
  profile: string,                // local draft / fallback; prefer kind:0
  prefs: { … },
  createdTs: number
}
```

Export helpers: `npub` / `nsec` (bech32) for **backup/copy**. **Import nsec is
out of scope for v1** (always mint on first run). Optional later: NIP-49
encrypted secret at rest; v1 may store raw in IndexedDB like today.

### 3.2 Crypto API surface

- Sign/verify via NDK / `nostr-tools` (noble secp).
- **SubtleCrypto Ed25519/X25519 removed** from identity.
- Trystero apps that signed with Ed25519 switch to Schnorr helpers over their
  existing payload shapes (or NIP-01 where they become Nostr apps). Toy rule:
  break old transcripts; no migration.

### 3.3 ECDH / sealed payloads (Buzz invites)

Same secp key for ECDH (NIP-44). Replace X25519 `encryptForPeer` /
`decryptFromPeer` with NIP-44 so Buzz invites keep working after the cutover.
Chirp DMs use NDK messages (also NIP-44 / NIP-17) — shared crypto primitive,
different UX and transport.

### 3.4 Mail’s separate `cb-mail` Ed25519 identity

Delete. Mail uses system `js/identity.ts` only.

### 3.5 Screen name vs kind:0

- Local `screenName` remains for Buzz/boot chrome.
- Chirp profile tab edits **kind:0** and mirrors `name` → `setScreenName`.

---

## 4. NDK — what “full NDK” means here

### 4.1 Packages to vendor

| Package | Role |
|---------|------|
| `@nostr-dev-kit/ndk` | Core: pool, subscriptions, publish, outbox, signers, user/profile |
| `@nostr-dev-kit/messages` | NIP-17 DMs / conversations (Chirp DMs tab) |
| `nostr-tools` | Transitive; bech32 / nip19 / low-level helpers |
| Cache adapter | **`@nostr-dev-kit/cache-dexie`** preferred (IndexedDB); sqlite-wasm if needed |
| `@noble/secp256k1` / `@noble/hashes` / `@scure/*` | Transitive |

Pull in when needed:

| Package | Role |
|---------|------|
| `@nostr-dev-kit/sessions` | Follows/session persistence if it replaces hand-rolled lists cleanly |
| `@nostr-dev-kit/sync` | NIP-77 — optional |
| Blossom client | Media upload/download |

**Do not vendor (v1):** React/Svelte/mobile kits, wallet/zap packages (zaps =
follow-on unless §14 flips).

### 4.2 Vendoring rules

`.claude/rules/vendoring.md`: `vendor/ndk/` + `SOURCE.md` + build. Static
imports only. COEP-safe same-origin workers/wasm.

### 4.3 NDK singleton lifecycle

- `js/nostr/`: `ensureNostr()` constructs NDK + `NDKPrivateKeySigner` from
  identity; Chirp (and later apps) call it.
- **Outbox model on** (NIP-65). Read/write relays come from kind **10002**
  when known; otherwise NDK’s normal bootstrap/`explicitRelayUrls` defaults —
  the same pattern other Nostr clients use. Do not invent a parallel relay
  registry or pc-only relay network.
- Optional settings UI may edit/publish the user’s NIP-65 list (standard
  relay preferences), not a bespoke “Relay” product tab.
- **Chirp independent of Trystero online state** — relays ≠ WebRTC. Buzz
  still uses `ensureOnline()` as today.

---

## 5. Chirp feature → NIP mapping (including new surfaces)

### 5.1 Existing Chirp surfaces (rewired)

| Chirp UI | Nostr | Notes |
|----------|-------|--------|
| Compose post | kind **1** | Drop 280 cap or keep as soft UX limit |
| Reply / thread | kind **1** + NIP-10 | |
| Quote / repost | kind **6** / NIP-18 | |
| Like | kind **7** (`+`) | |
| Profile | kind **0** | |
| Following | authors filter | kind **3** contact list |
| Firehose / Network | bounded kind 1 | see §5.4 |
| Mute / block | NIP-51 + local | publish mutes; block stays local reject |
| Lists | NIP-51 follow sets | publish when user opts in |
| Mentions / hashtags | `p` / `t` tags | |
| Notifications | `#p` subscription | include DM receipts in badge policy |
| Search | NIP-50 or local cache | |
| Media | Blossom / URL + imeta | drop mesh `mreq`/`mresp` |
| Settings (optional) | NIP-65 kind 10002 | standard relay prefs only — not a custom pool |

### 5.2 New Chirp surfaces (obvious Nostr gains)

| Feature | NIP / mechanism | UI sketch |
|---------|-----------------|-----------|
| **DMs** | NIP-17 (+ NIP-44), `@nostr-dev-kit/messages` | New **Messages** tab (or panel): conversation list, thread, compose to npub |
| **Delete note** | NIP-09 | “Delete” on own posts → kind 5; UI copy = **request**, not guarantee (§9.4) |
| **NIP-05** | NIP-05 | Profile field `name@domain`; verified badge when check passes |
| **Outbox / relay list** | NIP-65 kind 10002 | Follow the NIP; NDK outbox handles routing — no pc relay inventing |
| **Emoji reactions** | NIP-25 | Reaction picker beyond heart/`+` (keep like as default `+`) |
| **Bookmarks** | NIP-51 | Bookmark post → private/public bookmark set; Bookmarks view |
| **Published mutes** | NIP-51 | Mute syncs across Nostr clients |
| **`nostr:` / nevent links** | NIP-21 | Open profile/note from scheme or pasted entity |
| **npub/nsec backup** | nip19 | First-run + settings export (§9.2); **no import in v1** |

### 5.3 Explicitly not Buzz

| | **Chirp DMs (Nostr)** | **Buzz IM (Trystero)** |
|--|----------------------|-------------------------|
| Transport | Relays, store-and-forward | WebRTC mesh, live |
| Latency | Seconds OK; works offline-to-relay | Sub-second; typing/presence |
| Interop | Any NIP-17 client | pc peers only |
| Rooms / kick / topic | No (v1) | Yes |
| When to use | Async private notes to an npub | “Is Eric online? Instant chat” |

Help text must say both exist and when to use which.

**Entry points (required, not optional):**

| Surface | Live chat | Nostr DM |
|---------|-----------|----------|
| Cards | **Chat (live)** → Buzz | **Message** → Chirp DM |
| Chirp profile | — | **Message** → Messages compose |
| Buzz buddy | existing IM | optional overflow → Chirp DM |
| `chirp:dm?…` / `nostr:` | — | Chirp Messages |

Do not ship a single ambiguous “Message” that sometimes opens Buzz.

### 5.4 Firehose honesty

Public kind:1 is spam-heavy. Prefer renaming Firehose → **Network** with a
throttled/sampled public stream behind an explicit toggle; Following remains
the default home. New keys start with an **empty Following** — cold-start UX
in §9.3 (empty-state CTA / optional suggested follows), or day-one feels broken.

### 5.5 Media (and COEP)

Drop mesh hash fetch. Attach via Blossom and/or https URL + imeta (NIP-92).

**Hard constraint:** the desktop runs under `COEP: require-corp`. Cross-origin
`<img>` / `<video>` / `<audio>` **do not paint** unless the resource sends
`Cross-Origin-Resource-Policy` (or is same-origin). Random kind:0 `picture`
URLs and many CDNs will fail silently.

**v1 media strategy (pick implementation detail, lock the outcome):**

1. **Fetch → blob URL** via `fetch` only when CORS allows, then render from
   `blob:` (same-origin); or
2. **Same-origin proxy** (dev-server / SW path) that re-serves bytes with CORP; or
3. **Allowlist hosts** known to send CORP (document; brittle).

Blossom uploads should prefer servers that are CORS + CORP friendly for
read-back. Profile avatars use the same pipeline as post media — no raw
hotlink hoping COEP will forgive it.

Link-unfurl / OG previews are **out of v1** (same COEP pain).

### 5.6 Relays

**Deleted:** peer “be a relay,” IndexedDB relay aggregate, any pc-specific
relay network.

**Use:** ordinary Nostr relays via NDK + NIP-65 outbox. Bootstrap defaults are
whatever NDK/common clients use; the user’s kind 10002 is authoritative when
present. No separate Chirp relay protocol. **Do not merge sockets with
Trystero** (§0.10).

Some relays require **NIP-42 AUTH** or restrict writes — rely on NDK’s
handling; failed publishes surface a clear error, not a silent drop.

---

## 6. Features gained vs lost (Chirp)

### 6.1 Gained

| Gain | Why it matters |
|------|----------------|
| Interop with Damus/Primal/etc. | Same pubkey, same notes |
| Real offline catch-up | Relays store events; no peer must be online |
| **DMs (NIP-17)** | Private async messaging inside Chirp |
| NIP-05 verification | Portable human-readable ids |
| Delete (NIP-09) | **Request** deletion; relays/clients may keep a copy (§9.4) |
| Outbox / own relay list | Correct multi-relay read/write |
| Published follows/mutes/bookmarks | Portable social graph |
| Richer reactions | Beyond binary like |
| Global discovery (bounded) | Not limited to currently connected pc peers |
| Standard profiles (kind 0) | `picture`, `nip05`, `lud16`, etc. |
| Deep links (`nostr:`, nevent) | Share notes/profiles outside pc |

### 6.2 Lost or changed

| Loss / change | Mitigation |
|---------------|------------|
| Mesh-only audience (pc peers in `cb-feed`) | Posts are public on chosen relays (document clearly) |
| Peer “be a relay” volunteering | Ordinary Nostr relays + NIP-65 |
| Content-addressed P2P media (`mreq`) | Blossom / URLs |
| Guaranteed delivery only among online mesh friends | Better with relays; different trust (relay operators) |
| Custom string kinds (`post`/`like`/…) | Standard numeric kinds |
| Tight 280-only culture (if we relax cap) | Soft limit in compose still OK |
| Local-only mute/list secrecy (if we publish NIP-51) | Keep **block** local; mute publish optional/toggle |
| Ed25519 Chirp history | Wiped (toy rule) |
| Dependence on Trystero dial-up for reading feed | Chirp works whenever relays connect |

### 6.3 Unchanged (intentionally)

- Toolkit window, tray badge, compose chrome, tabbed reading UX (extended).
- Client-side **block** (not network exclusion).
- Buzz realtime IM/rooms/presence on Trystero.

---

## 7. What happens to `js/chirp/` modules

| Module | Fate |
|--------|------|
| `protocol.ts` | **Replace** envelope/sign; keep pure mention/hashtag UI helpers |
| `net.ts` | **Rewrite** on NDK |
| `dm.ts` | **New** — NDK messages façade |
| `store.ts` | **Shrink** to cache + UI indexes; wipe mesh schema |
| `lists.ts` | Sync follows/mutes/bookmarks to NIP-51 / kind 3 |
| `media.ts` | Blossom/URL; delete mesh fetch |
| `interactions.ts` / `notifications.ts` | NIP-25 / `#p` / DM indicators |

App view: add **Messages** tab; drop mesh Relay tab (optional NIP-65 settings
only); wire delete / reactions / bookmarks / NIP-05 fields.

---

## 8. Other apps — migrate, enrich, or keep Trystero

Principle: **Nostr for durable signed event logs; Trystero for realtime /
binary / live-host RPC.** Identity cutover (secp) hits everyone; transport
migration is per-app.

### 8.1 Summary matrix

| App | Transport today | Nostr? | Keep all functionality? | Plan |
|-----|-----------------|--------|-------------------------|------|
| **Chirp** | Trystero `cb-feed` | **Yes — full client** | Yes + gains (§6) | This epic |
| **Buzz** | Trystero lobby/rooms | **No (realtime)** | Yes only if Trystero kept | **Keep Trystero**; secp/NIP-44 for sigs/invites |
| **Beacon** | Trystero feed | **Yes** | Yes | Follow-on: same NDK patterns as Chirp (Markdown notes) |
| **Mail** | Trystero lobby | **Candidate** | Mostly (offline better) | Optional follow-on → NIP-17 or mail-shaped events; else stay Trystero |
| **Calendar** | Local VFS + Mail invites | **Partial** | **No** on stock NIP-52 alone | Stay VFS-first; optional publish/RSVP via NIP-52 |
| **Cards** | Local address book | **Enrich only** | **No** as pure Nostr store | Stay local; resolve kind:0; single npub fields |
| **Wire** | Trystero + binary chunks | **No** | No | Keep Trystero |
| **Collab** (Text/Paint/Sheet/Slide) | Trystero + Yjs | **No** | No | Keep Trystero |
| **DOOM / Chopper** | Trystero match | **No** | No | Keep Trystero |
| **net-fs / net-web** | Trystero RPC | **No** | No | Keep Trystero |
| **Presence** | Trystero action helper | N/A | — | Stays with Trystero apps |

### 8.2 Buzz (locked)

- Realtime IM, typing, read receipts, roster, password rooms, kicks: **Trystero.**
- After identity cutover: Schnorr on existing envelopes; NIP-44 for invite ECDH.
- Does **not** consume Chirp’s DM stack. No “Buzz becomes Nostr chat” in this
  design.

### 8.3 Beacon

- Same shape as Chirp (signed feed + backfill). Natural second NDK client
  (long-form/Markdown kind 1 or NIP-23 later).
- Out of Chirp v1 phases; reuse `js/nostr/`.

### 8.4 Mail

- Fits store-and-forward better than mesh. Possible future: NIP-17 threads or
  dedicated mail kinds; calendar invites become NIP-52 RSVP or stay mail-shaped.
- **Not required** for Chirp epic. Until migrated, Mail stays Trystero with new
  identity crypto.

### 8.5 Calendar

**Today:** VFS events, recurrence, categories, reminders; invites via Mail.

| Capability | On Nostr (NIP-52)? |
|------------|-------------------|
| Public timed/all-day events | Yes (31922/31923) |
| RSVP | Yes (31925) |
| Calendar collections | Yes (31924) |
| Private personal events | Weak (public by default; private = draft/extension) |
| Recurrence | Weak (omitted from NIP-52; client duplication or draft 52R) |
| Reminders / views | Local app |

**Plan:** keep VFS as source of truth. Optional later: “Publish event” /
invite via NIP-52 when Mail moves or via `js/nostr/`. Do **not** claim full
Calendar→Nostr parity in this epic.

### 8.6 Cards (contacts)

**Today:** local rolodex; Buzz + Mail pubkey fields; online from Buzz presence.

**Plan:** keep local store + private notes. After one npub identity, collapse
to a single pubkey field; fetch kind:0 for display (via COEP-safe media
pipeline). Buttons: **Chat (live)** → Buzz, **Message** → Chirp DM, **Mail**
→ Mail (§5.3). Not a NIP-51 follow-list replacement. Old Ed25519 hex on cards
is wiped with the identity cutover — no migration.

### 8.7 Wire, collab, games, net-fs, net-web

**Keep Trystero.** Binary streams, Yjs, tic-rate, live host RPC are not relay
event logs. Identity sigs only where applicable.

---

## 9. Platform requirements & blind spots (in scope)

These are easy to miss and **block a believable client** if ignored.

### 9.1 COEP / media / avatars

Covered in §5.5. Outcome: every remote image/video/audio Chirp shows must go
through a CORP-safe path (blob after CORS fetch, same-origin proxy, or
allowlisted CORP hosts). No bare cross-origin hotlinks in the shadow DOM.

### 9.2 nsec onboarding & backup

Identity cutover **always mints a new** secp key on first run (same spirit as
today’s Ed25519 `loadOrCreate`). **Importing an existing nsec is deferred** —
not in Chirp/identity v1.

Required UX:

1. **First run / after wipe:** mint keypair (no “import” choice).
2. **Immediately show backup:** npub + nsec (copy buttons) with a clear warning
   that losing the nsec loses the identity; dismiss only after acknowledge
   (checkbox or “I saved my nsec”).
3. **Settings later:** export/show nsec again (re-warn). No “replace identity
   from pasted nsec” until a later epic.
4. **Same nsec on two desktops** (if user manually copies): fine for Nostr;
   Buzz may show two peers with one pubkey — one help-line, not a blocker.

### 9.3 Cold start (empty Following)

A fresh key has no follows and a hostile public Network feed. v1 must include
at least one of:

- A small **suggested follows** pack (curated npubs) offered once, and/or
- Empty Following state that pushes compose + “add npub” instead of a spam wall.

(Import-nsec-as-cold-start is unavailable until import ships.) Default home
tab = **Following**, not Network (§5.4).

### 9.4 Delete is a request (NIP-09)

UI label/dialog: deleting publishes a kind-5 **deletion request**. Relays and
other clients may ignore it or retain copies. Do not promise “erased from the
internet.” Own-timeline UX may hide deleted ids locally after the request.

### 9.5 Buzz vs Chirp DM entry points

§5.3 table is mandatory. Cards/profile/Buzz overflow must not collapse into one
ambiguous Message action.

### 9.6 Load & main thread

- Vendor NDK lazy with Chirp (`js/nostr` / Chirp start), **not** on desktop boot.
- Toy volume: verify-on-main-thread is OK; if Following floods the UI, bound
  subscription limits / window older events before inventing a worker.

### 9.7 Notifications volume

`#p` + DMs on a public key can be noisy. Reuse mute/block; tray aggregates
unread without opening a firehose of toast spam. Prefer badging Chirp tray over
system-modal storms.

### 9.8 CI without public relays

`?mocknostr=1` (or a façade test double behind `js/nostr`) injects events and
accepts publishes in-memory so Playwright/CI do not depend on Damus/nos.lol.
PR-preview may additionally smoke a real relay.

---

## 10. URL schemes & interop

- `chirp:user?pk=` / `npub` → profile.
- `chirp:note?id=` / `nevent` → thread.
- `chirp:dm?pk=` / `npub` → Messages compose.
- `nostr:` (NIP-21) → Chirp dispatch.

---

## 11. Security & privacy (toy-honest)

- `nsec` in IDB — warn on export; first-run backup (§9.2).
- Public notes on relays are **world-readable**.
- DMs: NIP-17 metadata leakage to relays still exists; document honestly.
- Mute/block are not network exclusion.
- Never reuse Trystero signaling keys as user identity.
- Chirp DMs ≠ Buzz live-mesh trust model — different threat model.
- NIP-09 honesty (§9.4).

---

## 12. Out of scope (this epic / Chirp v1)

- Zaps / wallets / NIP-60 (unless §16 flips).
- **Import existing nsec** (backup/export only in v1).
- NIP-07 extension signer (we are the signer).
- Moving Buzz realtime onto relays.
- Sharing Trystero ↔ NDK WebSocket pools.
- Replacing Mail/Calendar/Cards storage with Nostr as primary.
- Running a relay inside pc.
- Preserving old Chirp mesh history.
- Link unfurls / OG previews (COEP).
- NDK React/Svelte UI kits.
- Wire/collab/games/net-fs/web on Nostr.

---

## 13. Implementation phases

### Phase 0 — Identity secp cutover + onboarding
- `js/identity.ts` → Nostr key; wipe old IDB.
- First-run mint + backup acknowledge (§9.2); no nsec import.
- Update Buzz/Mail/Beacon/Wire/collab sign + Buzz ECDH→NIP-44.
- Mail drops secondary key store.
- Trystero apps smoke on new sigs (**Buzz realtime unchanged**).

### Phase 1 — Vendor NDK + `js/nostr/`
- `vendor/ndk/` (core + cache + **messages**); `ensureNostr()`; lazy from Chirp.
- `?mocknostr=1` test double (§9.8).
- Unit-test construction; optional PR-preview network smoke.

### Phase 2 — Chirp read path
- Following + profiles (COEP-safe avatars); NDK outbox/NIP-65; delete mesh net
  + peer-relay stores; cold-start empty state (§9.3).

### Phase 3 — Chirp write path
- kind 1/6/7, replies, kind 0, kind 3, notifications, tray (§9.7).

### Phase 4 — Chirp DMs + obvious extras
- Messages tab (NIP-17); Cards/profile entry points (§5.3 / §9.5).
- NIP-09 delete with honest copy (§9.4); NIP-05; NIP-25 emoji; bookmarks;
  kind 10002 as standard prefs; NIP-21 schemes.

### Phase 5 — Media + polish
- Blossom/URL via COEP-safe pipeline (§5.5 / §9.1); search degrade; Network
  feed policy; help.md (Buzz vs DM, delete caveat, nsec backup).

### Later (separate, optional)
- Beacon on NDK; Mail→Nostr; Calendar NIP-52 publish; Cards kind:0 polish; zaps.

---

## 14. Testing

- **bun test:** nip19 round-trip; mention helpers; event/DM helpers with mock
  signer (no network); COEP media helper unit tests if pure.
- **Playwright:** mint + backup onboarding; compose/publish (`mocknostr`);
  follow; reply; like; delete copy; profile + NIP-05; **DM via mock**; Cards
  Chat vs Message targets; tray; avatar/media still visible under COEP.
- **Buzz regression:** typing/presence/IM still on Trystero after Phase 0.
- **PR preview:** optional real relay note + DM smoke.
- Four CI gates green.

---

## 15. Docs / help to update

- `js/apps/chirp/help.md` — Nostr client, DMs, nsec backup, delete caveat,
  vs Buzz; relays = standard Nostr.
- `js/apps/buzz/help.md` — still realtime mesh; points at Chirp for Nostr DMs.
- `js/apps/cards/help.md` — Chat (live) vs Message (Nostr).
- `CLAUDE.md` — secp identity; Chirp/NDK; Buzz=Trystero; COEP media note.
- `.claude/rules/vendoring.md` — NDK.
- This doc supersedes mesh/Ed25519 sections of 2026-06-21 Chirp design.

---

## 16. Open questions (resolve before Phase 2 coding)

1. **Firehose / Network policy:** sampled stream vs follows-only + toggle?
2. **Cache adapter:** Dexie vs sqlite-wasm?
3. **COEP media path:** blob-after-CORS vs SW/dev-server proxy vs allowlist?
4. **Blossom in Phase 5 vs URL+blob first?**
5. **Zaps in Chirp v1 or explicitly later?** (default: later)
6. **Mute publish default on or opt-in?**
7. **Suggested follows pack:** who curates the npubs? (import-nsec cold-start
   is off the table for v1)
8. **Mail invite path for Calendar:** keep Mail until Mail migrates, or early
   NIP-52 RSVP from Calendar?

---

## 17. Success criteria

- Same pubkey verifies on a stock Nostr client for kind 0 / 1 / DMs.
- Chirp Following, compose, reply, like, delete, profile, **DMs** work via
  NDK/NIP-65 with **no** Trystero `cb-feed` and **no** custom relay protocol.
- **Buzz realtime IM/typing/rooms still work on Trystero** after identity
  cutover.
- First-run **mint** + backup acknowledge (export only; no import);
  Cards/profile distinguish Chat (live) vs Message (Nostr).
- Remote media/avatars render under COEP (no blank CORP failures on the happy
  path).
- Delete UI does not claim global erasure.
- No Ed25519 in `js/identity.ts`; no Chirp mesh feed path; no “be a relay.”
- Help clearly distinguishes Chirp DMs vs Buzz chat.
- CI green with `mocknostr` (no public relay required for gates).
