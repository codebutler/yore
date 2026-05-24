# Invite-link sharing (capability links replace room names)

**Status:** design
**Date:** 2026-05-24
**Scope:** Replace slug-based room naming for Text + Paint with cryptographic invite links. Builds on the owner/peer model already shipped (`js/collab/y-session.js`, `cb-share-status`, the Connecting… window).

## Goal

Kill human-typed room names. A host clicks **Share…**, gets a copyable **invite link**, and sends it however they like. Anyone who opens the link is dropped straight into the session — no name to type, no name to guess. The link carries enough cryptographic material to guarantee there is no man-in-the-middle between people who legitimately hold it, and to let a joiner verify *who* is hosting.

## Decisions (locked with Eric)

- **Security model: secret + verified host.** The link carries both a random secret (capability) and the host's public key (identity).
- **Click-to-join only.** Opening the link boots PC and auto-joins. There is **no** Join menu item and no join-by-name path.
- **Ephemeral per session.** Each Share generates a fresh secret; stopping/restarting the session invalidates old links.

## Threat model (the core question: "no MITM?")

What we are defending, and how the link closes each gap:

- **WebRTC data channel** — already DTLS-encrypted end-to-end. TURN relays only ever forward ciphertext. No change needed.
- **Signaling path (Nostr relays)** — the only MITM vector. An active attacker on the relay swaps in their own SDP/DTLS fingerprint and transparently relays between host and peer. **Closed by the secret:** Trystero's `password` option AES-encrypts the SDP offer/answer (the vendored bundle errors `"incorrect room password when decrypting offer"`). A party without the secret cannot read or forge valid signaling, so it cannot insert itself and cannot even join.
- **Room discovery** — `roomId = SHA-256("cb-room|" + secret)`. Relays see only the hash; the room is unguessable and the secret is never transmitted.
- **Host impersonation by a fellow secret-holder** — the secret alone makes everyone-with-the-link equal. **Closed by the pubkey + a challenge:** the joiner sends a fresh random nonce to any member claiming to be host; the real host signs `roomId || nonce` with its Ed25519 key and the joiner verifies against the pubkey embedded in the link. `cb-share-status` then shows **"hosted by Alice ✓"**. A signature over a *fresh* nonce can't be replayed, so an insider can neither forge it (no private key) nor relay it (in the full mesh, the joiner also has a direct DTLS channel to the real host, which answers the joiner's own challenge). The ✓ means "same key as the link," not "verified human" — the screen name is still self-asserted.

**What no link can fix (explicit non-goal):** if the channel used to *deliver the link* is compromised, the reader holds the capability. Invite-by-link guarantees "no MITM between legitimate link-holders," not "the link cannot be stolen." This is the standard bootstrapping assumption for every invite link and is accepted.

## Link format

```
https://<this-origin><this-pathname>#i=<base64url(JSON)>
```

JSON payload:

```json
{ "v": 1, "app": "cb-text" | "cb-board", "s": "<base64url 32-byte secret>", "k": "<host Ed25519 pubkey, hex>" }
```

- Built from `location.origin + location.pathname` so the link points back at whatever deployment generated it (codebutler.com, localhost:8080, …).
- Carried in the **URL fragment** (`#i=`) — fragments are never sent to the static server or to relays.
- `app` tells the boot router which app to launch. `s` is the capability + Trystero password. `k` is the verified-host anchor.

## Architecture

The owner/peer substrate stays. This change swaps the *addressing + auth* layer and the *entry points*.

```
            invite link (#i=…)
                   │  (peer opens link → PC boots)
                   ▼
        js/collab/invite.js  ── parse #i=, strip fragment (replaceState),
                                launch target app, hand off descriptor
                   │ openInvite({app, roomId, secret, hostPubkey})
                   ▼
   app.openInvite ──► app/share.js  startPeerSession(descriptor)
                                          │
   app/share.js  startHostSession() ──────┤  (host: generate secret → link)
                                          ▼
                          js/collab/y-session.js
        joinSession({ roomId, password, role, expectHostPubkey?, ydoc, awareness, hooks })
        - getTrystero().joinRoom({ appId, password }, roomId)
        - peer challenges host; host signs roomId||nonce; peer verifies vs expectHostPubkey
        - everything else (sync, awareness, member list, state machine) unchanged
```

## Components

### `js/collab/invite.js` (new) — link codec + boot router

- `buildInviteLink({ app, secret, hostPubkey }) → string` — JSON → base64url → `location.origin+pathname+"#i="+payload`.
- `parseInviteLink(hashOrUrl) → { v, app, secret, hostPubkey } | null` — tolerant parse; returns null on any malformed/old version.
- `roomIdForSecret(secret) → Promise<string>` — `base64url(SHA-256("cb-room|" + secretB64url))`.
- `consumeInviteOnBoot()` — called once during desktop boot. If `location.hash` holds a valid `#i=`: `history.replaceState` to strip the fragment (keep the secret out of the address bar and out of reload), then launch the target app and call its `openInvite(descriptor)` where `descriptor = { roomId, secret, hostPubkey, app }`. No-op when absent.

### `js/collab/y-session.js` (change addressing + add host verification)

- `joinSession` signature changes from `{ slug, appId, role, … }` to `{ roomId, appId, password, role, expectHostPubkey?, … }`.
- `joinRoom({ appId, password }, roomId)` instead of `roomNameFor(appId, slug)`. **Delete** `ROOM_PREFIX_BY_APP` and `roomNameFor`.
- **Host verification (challenge-response, new `host-verify` action):** when a peer (`expectHostPubkey` set) sees a member announce `role: 'host'`, it sends that peer a fresh 16-byte nonce. The host replies with an Ed25519 signature over `roomId || nonce` using `identity.signingPrivateKey`. The joiner imports `expectHostPubkey` (`crypto.subtle.importKey('raw', hexToBytes(k), { name: 'Ed25519' }, false, ['verify'])`) and verifies. Pass → host is verified; the host's announced `screenName` flows to the status hook for "hosted by X ✓". Fail / different pubkey → that member is not treated as the verified host.
- This rides the existing per-member presence (for the member list / count) and adds only the verify exchange. The connecting → connected transition can additionally gate on a *verified* host (a peer that finds a `role:host` member but never verifies it stays unverified rather than flipping to a spoofable connected state).
- The connecting/connected/disconnected state machine, sync, awareness, and member-count logic are otherwise unchanged. The host side does not initiate verification; it only answers challenges.

### `js/collab/share-dialogs.js` (repurpose)

- **Remove** `promptShareSlug` and `promptJoinSlug` (and `sanitizeSlug` — no slugs left).
- **Add** `showInviteDialog(link)` — a small dialog showing the invite link (read-only field) + a **Copy** button (uses `navigator.clipboard`). Informational; closing it does not stop hosting.

### `cb-share-status` (extend display)

- Peer side, when a verified host is known: render **"hosted by <name> ✓"** alongside the member count. Add an optional `hostName` to `set({ role, state, memberCount, hostName })`. Host side unchanged ("Sharing · N here").

### `js/app-registry.js` + apps — `openInvite` module hook

- Document and route a new optional module method `openInvite(descriptor)`, parallel to the existing `openFile`. The boot router launches the app through the normal path, then calls `instance.openInvite(descriptor)`.
- **Text** `openInvite` → existing peer-window mount, now seeded from the descriptor instead of a slug.
- **Paint** `openInvite` → existing transient peer-window mount, seeded from the descriptor.

### Host entry (both apps)

- **Share…** menu item: generate 32 random bytes (`crypto.getRandomValues`), derive `roomId`, start hosting via `joinSession` with `role: 'host'` and `password: secret`, then `showInviteDialog(buildInviteLink({ app, secret, hostPubkey: identity.signingPubkey }))`. Hosting starts immediately so peers can join as soon as they receive the link.

## What changes vs. what ships today

- **Reused unchanged:** owner/peer model, read-only + auto-recover, `cb-share-status` (extended, not rewritten), the Connecting… window, the y-sync/y-aware/presence channels, the network `joinRoom` proxy (password rides through `config` next to `turnConfig`).
- **Removed:** Join menu items (Text + Paint), `promptJoinSlug`/`promptShareSlug`/`sanitizeSlug`, slug→room naming (`ROOM_PREFIX_BY_APP`, `roomNameFor`), the slug parameter throughout the peer/host flows.
- **Added:** `js/collab/invite.js`, the `openInvite` registry hook, host-presence signing + peer verification, `showInviteDialog`, the boot-time invite consumption.

## Non-goals

- Securing the link-delivery channel (inherent; see threat model).
- Rejoin-by-name / durable room identity. Lose the link → ask for a new one.
- Multiple simultaneous hosts, host hand-off, or per-recipient links / revocation lists. One host per session; one link per session.
- Persisting the secret across reloads. A reload after the fragment is stripped is not auto-rejoined (the peer would re-open the original link).
- Encrypting the data channel beyond DTLS, or AEAD-ing app payloads (the forward-secret variant was considered and dropped as over-scope; Trystero password + DTLS already give confidentiality + MITM resistance).

## Risks / open items

- **Boot timing.** `consumeInviteOnBoot` must run after the desktop + app registry are ready but should feel immediate. Needs a defined hook point in the boot sequence; the Connecting… window covers any visible latency.
- **Screen name is self-asserted.** The signature proves the host holds the private key for `k`; the *display name* ("Alice") is still whatever that identity set. The ✓ means "same key as the link," not "verified human." Acceptable and worth a tooltip.
- **Fragment hygiene.** `replaceState` strips `#i=` immediately on consume; the secret still briefly exists in the opened-tab URL and in whatever app the link was pasted into (chat history) — that is the delivery-channel assumption.
- **Offline peer.** Opening a link while offline triggers the existing dial-up modal before the Connecting… window resolves; no special handling.
- **Old/foreign links.** `parseInviteLink` returns null on unknown `v` or malformed payload; the router silently no-ops so a stray `#i=` never wedges boot.
