# Chirp → real Nostr client (full NDK) — design

**Date:** 2026-07-24 (rev 8)  
**Status:** Phases 0–5 complete (rev 8 design)  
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
2. **Chirp speaks Nostr over relays via full NDK**, not Trystero `yore-feed`.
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
9. **Chirp UI stays toolkit.** NDK React/Svelte packages are not used.
10. **Do not share WebSocket pools with Trystero.** Parallel relay connections
    are fine; neither library offers a clean shared-socket API.
11. **Nostr is a system service (`sdk/system/nostr/internal/`), not Chirp-private.** NDK,
    signer, Blossom upload/download, media proxy helpers, and upload audit
    live there. Chirp / Beacon / Mail / Calendar consume it. A     dedicated **Settings → P2P** app (`settings-p2p`) owns buried prefs: npub
    display, relay/outbox hints, Blossom server list, **upload audit log +
    delete**, and (later) Trystero mesh settings.
12. **Other apps:** migrate only where Nostr fits (§8). Calendar/Cards
    local-first + enrichment; Beacon/Mail candidates; games/collab/Wire stay
    Trystero-only.
13. **Blind spots in §9 are requirements** — COEP/media, Buzz-vs-DM entry
    points, honest NIP-09 delete. (nsec import/backup UI deferred — silent
    mint.)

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
┌──────── Chirp / Beacon / Mail / Calendar (later) ────┐
│  app UI only — no direct NDK / Blossom imports       │
└───────────────────────┬──────────────────────────────┘
                        │
┌───────────────────────▼──────────────────────────────┐
│  sdk/system/nostr/internal/  — SYSTEM SERVICE                         │
│  ensureNostr() → NDK singleton + signer              │
│  blossom.ts   → upload / delete / server list        │
│  audit.ts     → local upload audit log (IDB)         │
│  media-url.ts → SW proxy / blob helpers              │
│  mock.ts      → ?mocknostr=1 test double             │
└───────────────┬───────────────────┬──────────────────┘
                │                   │
                │                   ▼
                │     ┌─────────────────────────────┐
                │     │ settings-p2p (Settings)     │
                │     │ Nostr · uploads · Trystero… │
                │     │ upload audit + Delete       │
                │     └─────────────────────────────┘
                ▼
┌──────────────────────────────────────────────────────┐
│  vendor/ndk/ + Blossom HTTP + SW /media-proxy        │
└──────────────────────────────────────────────────────┘

sdk/system/identity.ts  →  secp nsec / npub hex → signer for NDK + Blossom 24242

Trystero (realtime)  →  Buzz, collab, games, Wire, net-fs/web, dial-up
```

**Why a system service (not baked into Chirp):** Beacon, Mail, Calendar NIP-52,
and Cards kind:0 lookup will need the same NDK/Blossom/audit. Chirp-owned
singletons force cross-app imports (forbidden) or duplicate pools. Hoist once.

**Why `settings-p2p`:** buried but discoverable; holds Nostr prefs + upload
audit today, and is the home for future **Trystero** mesh prefs — one P2P
control panel, not a Nostr-only silo. Audit log must not clutter Chirp’s UI.

- **Chirp:** `apps/chirp/` + `js/chirp/` façade that calls `sdk/system/nostr/internal/` only.
- **Settings:** `apps/settings-p2p/` — category `setting`, like
  `settings-network` / `settings-sharing`.
- **Lazy:** `ensureNostr()` on first consumer (Chirp open or settings open) —
  not at desktop boot.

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

Key lives in IndexedDB like today. **No v1 UI to import, export, or backup
nsec** — mint on first run via `loadOrCreate` and keep going. Showing **npub**
in profile/settings (public id) is fine; revealing/copying the secret is a
later epic. Optional later: NIP-49 at rest, nip19 import/export.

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

### 3.4 Mail’s separate `yore-mail` Ed25519 identity

Delete. Mail uses system `sdk/system/identity.ts` only.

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
| Cache adapter | **`@nostr-dev-kit/cache-dexie`** (IndexedDB) — locked |
| `@noble/secp256k1` / `@noble/hashes` / `@scure/*` | Transitive |

Pull in when needed:

| Package | Role |
|---------|------|
| `@nostr-dev-kit/sessions` | Follows/session persistence if it replaces hand-rolled lists cleanly |
| `@nostr-dev-kit/sync` | NIP-77 — optional |
| Blossom client | Upload/download (BUD-01/02); kind 24242 auth + 10063 list |

**Do not vendor (v1):** React/Svelte/mobile kits, wallet/zap packages (zaps =
follow-on unless §14 flips).

### 4.2 Vendoring rules

`.claude/rules/vendoring.md`: `vendor/ndk/` + `SOURCE.md` + build. Static
imports only. COEP-safe same-origin workers/wasm.

### 4.3 NDK singleton lifecycle

- `sdk/system/nostr/internal/`: `ensureNostr()` constructs NDK + `NDKPrivateKeySigner` from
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
| **Show npub** | nip19 | Profile/settings public id only; **no nsec reveal/import/export in v1** |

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

### 5.4 Home feed & Network

**Home = Following** (normal Nostr Twitter-clone behavior). Rename Firehose →
**Network**: optional, throttled/sampled public kind:1 — never the default
landing tab.

Cold start: empty Following is expected. Ship a **Suggested follows** UI wired
to an in-repo list that starts **empty**; Eric adds his npub once identity is
stable (§9.3). Empty-state CTA also allows paste/add npub.

### 5.5 Media — upload + display (must work in v1)

Drop mesh `mreq`/`mresp`. Media is required from the first NDK Chirp ship —
no text-only phase.

#### Display (COEP)

Page runs under `COEP: require-corp`. Bare cross-origin `<img src=https://…>`
fails without CORP.

**Locked display path:**

1. **Primary:** service-worker **media proxy** — e.g. same-origin
   `/media-proxy?url=…` (or content-addressed cache URL). SW fetches upstream,
   responds with bytes + `Cross-Origin-Resource-Policy: cross-origin` (and
   sensible cache/size limits; https only).
2. **Secondary:** when `fetch(url)` already succeeds with CORS, use
   `blob:` object URLs (same-origin; no proxy hop).

Avatars (`picture`) and post attachments use the same pipeline. Link unfurls /
OG previews stay out of v1.

#### Upload — how bytes leave the browser

Attaching a file is two problems: **(1) get bytes onto a host with a public
URL**, **(2) put that URL (and hash) on the Nostr event**. Options:

| Option | How it works | Pros | Cons |
|--------|----------------|------|------|
| **A. Blossom `PUT /upload`** (BUD-02) | Resize locally → `PUT` to a Blossom server with `Authorization: Nostr <base64 kind:24242>` signed by our secp identity → server returns/serves `GET /<sha256>` | Standard Nostr media; other clients resolve via hash + author’s kind **10063** server list (BUD-03 / NIP-B7); content-addressed | Need ≥1 working server; quotas/payment (BUD-07) on some hosts; must verify CORS on upload (`Access-Control-Allow-Origin` required by BUD-01) |
| **B. Same-origin upload relay** | Browser `PUT`s to pc origin (SW or tiny Worker/R2); server stores or forwards to Blossom | Avoids flaky browser↔Blossom CORS; can force CORP on read | Extra infra; if storage isn’t Blossom-compatible, weaker interop |
| **C. Paste URL only** | User pastes `https://…`; we tag `imeta` | Tiny code | **Does not meet “media must work”** — no file picker path; display still needs proxy; not a real attach flow |
| **D. Inline / data URLs** | Embed in event | — | **Reject** — size, relays, interop |
| **E. Keep mesh mreq** | Old Chirp P2P fetch | Works on pc mesh | Not Nostr; dual stack; out of scope |

**Locked upload path: A (Blossom), with B as escape hatch if public Blossom
upload CORS/auth is too painful in practice.**

Concrete v1 flow:

1. User picks image (reuse resize caps from today’s `media.ts` / Chirp).
2. `sdk/system/nostr/internal/blossom.ts`: sha256 → `PUT /upload` with kind **24242** auth.
3. **Append audit row** (`sdk/system/nostr/internal/audit.ts`): `{ id, sha256, url, server, mime,
   size, uploadedAt, sourceApp }` in IndexedDB — never silent.
4. Publish note/profile with URL + `imeta` / hash; update kind **10063**.
5. Render via SW proxy (or blob if CORS GET works).

**Settings → P2P → Uploads:** list audit rows (newest first); **Delete**
calls Blossom `DELETE /<sha256>` with 24242 `t=delete`, then marks/removes the
audit row. Honest copy: deletes this server’s copy only; mirrors/notes may
remain. Failed delete keeps the row and shows an error.

Default server list: one or two known public Blossom hosts (document in code;
swappable in settings). If dogfood shows upload broken, add escape hatch **B**.

#### Media concerns (honest)

- **Public Blossom reliability** — servers fill up, rate-limit, or charge;
  mitigate with 10063 multi-server + mirror later (BUD-04), and B if needed.
- **Auth** — every upload is a signed Nostr event; identity cutover must land
  before media.
- **COEP** — upload CORS ≠ display CORP; SW proxy covers display even when
  `<img>` hotlink would fail.
- **Video/audio** — same upload/display pipeline; keep size caps; range
  requests nice-to-have on proxy.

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
| Mesh-only audience (pc peers in `yore-feed`) | Posts are public on chosen relays (document clearly) |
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
| **Chirp** | Trystero `yore-feed` | **Yes — full client** | Yes + gains (§6) | This epic |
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
- Out of Chirp v1 phases; reuse `sdk/system/nostr/internal/`.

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
invite via NIP-52 when Mail moves or via `sdk/system/nostr/internal/`. Do **not** claim full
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

Covered in §5.5. **SW media proxy + blob fallback**; Blossom upload (A) with
same-origin upload relay (B) as escape hatch. No bare cross-origin hotlinks.

### 9.2 Identity mint (no backup/import UI)

Identity cutover **mints a new** secp key on first run — same spirit as
today’s Ed25519 `loadOrCreate` (silent, persisted in IDB). **Out of v1:**

- Import existing nsec  
- Export / copy / “save your nsec” backup acknowledge  
- Replace identity from pasted secret  

Users who clear site data get a new identity (toy-acceptable). Displaying
**npub** as the public handle is in scope; treating the secret as a
user-facing portable credential is not.

### 9.3 Cold start (Following home)

**Home tab = Following.** Empty Following is normal for a new key.

- Ship **Suggested follows** UI + in-repo list module (e.g.
  `js/chirp/suggested-follows.ts`) that exports an array of `{ npub, label? }`.
  **List ships empty**; Eric adds his stable npub later — no fake pack.
- Empty-state CTA: add/paste npub, and show Suggested when the list is
  non-empty.
- **Network** is optional/throttled, not the default home (§5.4).

### 9.4 Delete is a request (NIP-09)

UI label/dialog: deleting publishes a kind-5 **deletion request**. Relays and
other clients may ignore it or retain copies. Do not promise “erased from the
internet.” Own-timeline UX may hide deleted ids locally after the request.

### 9.5 Buzz vs Chirp DM entry points

§5.3 table is mandatory. Cards/profile/Buzz overflow must not collapse into one
ambiguous Message action.

### 9.6 Load & main thread

- Vendor NDK lazy with Chirp (`sdk/system/nostr/internal` / Chirp start), **not** on desktop boot.
- Toy volume: verify-on-main-thread is OK; if Following floods the UI, bound
  subscription limits / window older events before inventing a worker.

### 9.7 Notifications volume

`#p` + DMs on a public key can be noisy. Reuse mute/block; tray aggregates
unread without opening a firehose of toast spam. Prefer badging Chirp tray over
system-modal storms.

### 9.8 CI without public relays

`?mocknostr=1` (or a façade test double behind `sdk/system/nostr/internal`) injects events and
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

- `nsec` in IDB — same trust model as today’s private key blobs; no export UI.
- Public notes on relays are **world-readable**.
- DMs: NIP-17 metadata leakage to relays still exists; document honestly.
- Mute/block are not network exclusion.
- Never reuse Trystero signaling keys as user identity.
- Chirp DMs ≠ Buzz live-mesh trust model — different threat model.
- NIP-09 honesty (§9.4).

---

## 12. Out of scope (this epic / Chirp v1)

- Zaps / wallets / NIP-60.
- **Import / export / backup nsec** (silent mint only in v1).
- NIP-07 extension signer (we are the signer).
- Moving Buzz realtime onto relays.
- Sharing Trystero ↔ NDK WebSocket pools.
- Replacing Mail/Calendar/Cards storage with Nostr as primary.
- Running a relay inside pc.
- Preserving old Chirp mesh history.
- Link unfurls / OG previews (COEP).
- NDK React/Svelte UI kits.
- Wire/collab/games/net-fs/web on Nostr.
- Pre-filled suggested-follows celebrities (list starts empty).

---

## 13. Implementation phases

### Phase 0 — Identity secp cutover
- `sdk/system/identity.ts` → Nostr key; wipe old IDB; silent mint (§9.2).
- Update Buzz/Mail/Beacon/Wire/collab sign + Buzz ECDH→NIP-44.
- Mail drops secondary key store.
- Trystero apps smoke on new sigs (**Buzz realtime unchanged**).

### Phase 1 — Vendor NDK + `sdk/system/nostr/internal/` + settings-p2p
- `vendor/ndk/` (core + cache + **messages**); Blossom client helpers.
- `sdk/system/nostr/internal/`: `ensureNostr()`, blossom upload/delete, **audit log IDB**,
  media-url helpers, `?mocknostr=1`.
- `apps/settings-p2p/`: npub, Blossom servers, **Uploads audit + Delete**.
- Register in app-registry; lazy from Settings / first Chirp open.
- Unit tests for audit + mock; optional PR-preview network smoke.

### Phase 2 — Chirp read path
- Following as home + empty suggested-follows list; profiles via COEP-safe
  avatars (SW proxy); NDK outbox/NIP-65; delete mesh net + peer-relay stores.

### Phase 3 — Chirp write path
- kind 1/6/7, replies, kind 0, kind 3, notifications, tray (§9.7).
- **Media attach** via Blossom + SW proxy (§5.5) — not deferred to a later
  “polish only” phase; may land as Phase 3b if needed but **before** calling
  Chirp feature-complete.

### Phase 4 — Chirp DMs + obvious extras
- Messages tab (NIP-17); Cards/profile entry points (§5.3 / §9.5).
- NIP-09 delete with honest copy (§9.4); NIP-05; NIP-25 emoji; bookmarks;
  kind 10002 as standard prefs; NIP-21 schemes; mute publish on by default.

### Phase 5 — Polish
- Network feed throttle; search degrade; help.md; harden Blossom defaults /
  optional same-origin upload escape hatch if public hosts fail dogfood.

### Later (separate, optional)
- Beacon on NDK; Mail→Nostr; Calendar NIP-52 publish; Cards kind:0 polish; zaps.

---

## 14. Testing

- **bun test:** nip19 round-trip; mention helpers; event/DM helpers with mock
  signer (no network); COEP media helper unit tests if pure.
- **Playwright:** compose/publish (`mocknostr`);
  follow; reply; like; delete copy; profile + NIP-05; **DM via mock**; Cards
  Chat vs Message targets; tray; avatar/media still visible under COEP.
- **Buzz regression:** typing/presence/IM still on Trystero after Phase 0.
- **PR preview:** optional real relay note + DM smoke.
- Four CI gates green.

---

## 15. Docs / help to update

- `apps/chirp/help.md` — Nostr client, DMs, delete caveat, vs Buzz; relays =
  standard Nostr.
- `apps/buzz/help.md` — still realtime mesh; points at Chirp for Nostr DMs.
- `apps/cards/help.md` — Chat (live) vs Message (Nostr).
- `CLAUDE.md` — secp identity; Chirp/NDK; Buzz=Trystero; COEP media note.
- `.claude/rules/vendoring.md` — NDK.
- This doc supersedes mesh/Ed25519 sections of 2026-06-21 Chirp design.

---

## 16. Resolved decisions (were open questions)

| # | Topic | Decision |
|---|--------|----------|
| 1 | Home / public feed | **Following** is home; **Network** = optional throttled public sample |
| 2 | Cache | **Dexie** (IndexedDB) |
| 3 | COEP display | **SW media proxy** primary; **blob** when CORS `fetch` works |
| 4 | Media attach | **Must work in v1** — **Blossom upload (A)**; same-origin upload relay **(B)** if public Blossom fails; no text-only phase |
| 5 | Zaps | **Not supported** (later) |
| 6 | Mute publish | **On by default** (NIP-51) |
| 7 | Suggested follows | **UI + empty in-repo list**; Eric fills npub later; empty-state CTA |
| 9 | Nostr ownership | **`sdk/system/nostr/internal/` system service** + **`settings-p2p`** (P2P settings; audit log + delete, prefs); Chirp is a consumer |

---

## 17. Success criteria

- Same pubkey verifies on a stock Nostr client for kind 0 / 1 / DMs.
- Chirp **Following** home, compose, reply, like, delete, profile, **DMs**,
  **media attach+display** work via NDK/NIP-65/Blossom with **no** Trystero
  `yore-feed` and **no** custom relay protocol.
- **Buzz realtime IM/typing/rooms still work on Trystero** after identity
  cutover.
- Settings → P2P shows upload audit and can delete Blossom blobs for those
  rows (best-effort per server).
- Silent identity mint (no nsec import/export UI); Cards/profile distinguish
  Chat (live) vs Message (Nostr).
- Remote media/avatars render under COEP via SW proxy / blob.
- Suggested-follows UI present; list may be empty.
- Delete UI does not claim global erasure; mutes publish by default.
- No Ed25519 in `sdk/system/identity.ts`; no Chirp mesh feed path; no “be a relay.”
- Help clearly distinguishes Chirp DMs vs Buzz chat.
- CI green with `mocknostr` (no public relay required for gates).
