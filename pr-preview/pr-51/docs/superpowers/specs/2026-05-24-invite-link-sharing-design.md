# Invite-link sharing on a layered internal-URL system

**Status:** design
**Date:** 2026-05-24
**Scope:** Replace slug-based room naming for Text + Paint with cryptographic invite links, delivered through a layered internal-URL system + clipboard wrapping. Builds on the owner/peer model already shipped (`js/collab/y-session.js`, `cb-share-status`, the Connecting… window).

## Goal

Kill human-typed room names. A host clicks **Share…** and gets a copyable link; anyone who opens it is dropped straight into the session — nothing to type, nothing to guess. The link carries enough cryptographic material to prevent man-in-the-middle between people who legitimately hold it, and to let a joiner verify *who* is hosting. The link is expressed as an ordinary PC **internal URL** so it routes the same whether it arrives via the Run dialog, a desktop alias, a Buddies message, or a web link clicked from outside PC.

## Decisions (locked with Eric)

- **Security model: secret + verified host.** The link carries a random secret (capability) and the host's public key (identity).
- **Click-to-join only.** Opening the link auto-joins. There is **no** Join menu item and no join-by-name path.
- **Ephemeral per session.** Each Share generates a fresh secret; stopping/restarting invalidates old links.
- **The internal URL is canonical.** `paint:join?…` / `text:join?…` — the scheme encodes the app, so no `app` field and no new registry hook (reuse the existing `openUrl`).
- **Clipboard magic:** copying an internal URL writes the portable external web link to the system clipboard; pasting an external web link unwraps back to the internal URL. Routers also accept the external form directly (completeness backstop).
- **Buddies linkification is a follow-up**, not part of this change.

## Layered architecture

Four layers, three of which already exist in some form:

```
Layer 3  external web link  https://<origin>/#link=<enc(internal URL)>
   │        (boots PC, then routes the inner internal URL)
   ▼
Layer 0  clipboard magic (js/clipboard.js)
   │   copy: internal URL → wrap to external web link → system clipboard
   │   paste: external web link → unwrap to internal URL
   ▼
Layer 1  internal URL routing (js/url-schemes.js, EXISTS)
   │   dispatchUrl("paint:join?…") → app.openUrl(url, parsed)
   │   already used by Run dialog, aliases (file-opener), Page, Slide
   ▼
Layer 2  share actions as internal URLs (NEW app code)
       text/paint openUrl handles join?s=&k=; Share menu mints the URL
       crypto: secret → roomId + Trystero password; pubkey → verified host
```

Same `paint:join?s=…&k=…` flows through every entry point: the Run dialog, a VFS/desktop alias `target`, a Buddies message (once linkified), or — wrapped — a web link clicked from outside PC.

## Threat model (the core question: "no MITM?")

- **WebRTC data channel** — already DTLS-encrypted end-to-end; TURN relays forward only ciphertext. No change.
- **Signaling path (Nostr relays)** — the only MITM vector. Closed by the **secret**: Trystero's `password` AES-encrypts the SDP offer/answer (the vendored bundle errors `"incorrect room password when decrypting offer"`), so a party without the secret can neither read nor forge valid signaling, and cannot join.
- **Room discovery** — `roomId = SHA-256("cb-room|" + secret)`; relays see only a hash, the room is unguessable, the secret is never transmitted.
- **Host impersonation by a fellow secret-holder** — closed by the **pubkey + a challenge**: the joiner sends a fresh nonce to any member claiming `role: 'host'`; the real host signs `roomId || nonce` with its Ed25519 key; the joiner verifies against the pubkey from the link. `cb-share-status` then shows **"hosted by Alice ✓"**. A fresh-nonce signature can't be replayed; an insider can't forge it (no private key) nor relay it (the joiner has its own direct DTLS channel to the real host). The ✓ means "same key as the link," not "verified human" — the screen name is self-asserted.

**What no link can fix (explicit non-goal):** if the channel that *delivers* the link is compromised, the reader holds the capability. Invite-by-link guarantees "no MITM between legitimate link-holders," not "the link can't be stolen." Standard, accepted.

## Internal URL format

```
text:join?s=<base64url 32-byte secret>&k=<host Ed25519 pubkey hex>
paint:join?s=…&k=…
```

- Action is the path (`join`); parameters ride the query. `new URL("text:join?s=x")` parses `pathname:"join"`, `searchParams` — the app's `openUrl` reads them.
- `s` doubles as capability and Trystero password. `k` anchors host verification.
- The scheme is the app's registry id (`text`, `paint`), claimed implicitly by `url-schemes` — no declaration needed. (`cb-text` / `cb-board` are the Trystero room appIds inside `y-session`, unrelated to the URL scheme.)

## External web link + clipboard magic

- **External form:** `location.origin + location.pathname + "#link=" + encodeURIComponent(internalUrl)`. Points back at the deployment that minted it; carried in the **fragment** so it never reaches the static server or relays.
- **`toExternalLink(internalUrl)` / `fromExternalLink(webUrl) → internalUrl|null`** live in `js/url-schemes.js` (generic URL-system concern). `fromExternalLink` only unwraps when the inner payload is a recognized internal scheme URL, so an unrelated `#fragment` is never mangled.
- **`js/clipboard.js` (new)** centralizes copy/paste:
  - `copyText(text)` — if `text` is an internal scheme URL, wrap via `toExternalLink` before `navigator.clipboard.writeText`. All Copy buttons route through here.
  - A document-level `copy` handler — when the selection is exactly an internal URL (e.g. a rendered link), rewrite `clipboardData` to the wrapped form.
  - A document-level `paste` handler — if the pasted text is an external `#link=` URL, `preventDefault` and insert the unwrapped internal URL at the caret.
  - Browser reality: we hook our own helper + the PC tab's `copy`/`paste` events, not the OS clipboard globally. That is exactly the PC↔system boundary we want.
- **Routers accept both forms (completeness):** `dispatchUrl` (and link-click handlers) first try `fromExternalLink`; a same-origin `#link=` is routed internally instead of navigating/reloading.

## Components

### `js/url-schemes.js` (extend — exists)
Add `toExternalLink`, `fromExternalLink`, `isInternalUrl`. Teach `dispatchUrl` to unwrap an external `#link=` to its internal URL before routing. No change to the existing scheme-index / `openUrl` dispatch.

### `js/clipboard.js` (new)
`copyText(text)` + install the document-level `copy`/`paste` magic on boot. Pure wrapping/unwrapping; no knowledge of sharing.

### Boot bridge (small — placed in the existing boot sequence)
On startup, if `location.hash` is `#link=<…>`, `fromExternalLink` it, `dispatchUrl` the result, then `history.replaceState` to strip the fragment (keep the secret out of the address bar and out of reload). No-op when absent or unrecognized.

### `js/collab/invite.js` (new — crypto + URL minting)
`randomSecret()`, `roomIdForSecret(secret)` (`base64url(SHA-256("cb-room|"+s))`), `buildJoinUrl({ scheme, secret, hostPubkey })`, `parseJoinParams(parsed)`. No DOM, no transport.

### `js/collab/y-session.js` (addressing + host verification)
- `joinSession({ roomId, appId, password, role, expectHostPubkey?, ydoc, awareness, hooks })`; `joinRoom({ appId, password }, roomId)`. **Delete** `ROOM_PREFIX_BY_APP` and `roomNameFor`.
- New `host-verify` action: a peer with `expectHostPubkey` challenges any `role:host` member with a fresh nonce; the host replies with an Ed25519 signature over `roomId || nonce`; the peer verifies via `crypto.subtle.importKey('raw', hexToBytes(k), { name:'Ed25519' }, false, ['verify'])`. The verified host's `screenName` flows to the status hook. The connecting → connected transition may gate on a *verified* host.
- Sync, awareness, member-count, and the connecting/connected/disconnected state machine are otherwise unchanged.

### `js/collab/share-dialogs.js` (repurpose)
Remove `promptShareSlug` / `promptJoinSlug` / `sanitizeSlug`. Add `showInviteDialog(internalUrl)` — shows the link with a **Copy** button that calls `copyText` (so the system clipboard gets the wrapped external link). Informational; closing it doesn't stop hosting.

### Apps (Text + Paint)
- Implement `openUrl(url, parsed)` → if `pathname === 'join'`, start a peer session from `{ roomId: roomIdForSecret(s), secret: s, hostPubkey: k }` behind the existing Connecting… window. (`join` is the only action initially; `share` could be added later for symmetry.)
- **Share…** menu: `randomSecret()` → start hosting (`role:'host'`, `password:secret`) → `showInviteDialog(buildJoinUrl({ scheme, secret, hostPubkey: identity.signingPubkey }))`. Hosting starts immediately.
- **Remove the Join… menu item** and the slug-based peer/host wiring.

### `cb-share-status` (extend)
Peer side: render **"hosted by <name> ✓"** once a host is verified. `set({ role, state, memberCount, hostName })`. Host side unchanged.

## What changes vs. what ships today

- **Reused unchanged:** owner/peer model, read-only + auto-recover, the Connecting… window, the y-sync/y-aware/presence channels, the `joinRoom` proxy (password rides in `config` next to `turnConfig`), and the entire existing `url-schemes` dispatch.
- **Removed:** Join menu items (Text + Paint), `promptJoinSlug`/`promptShareSlug`/`sanitizeSlug`, slug→room naming (`ROOM_PREFIX_BY_APP`, `roomNameFor`), the slug parameter throughout.
- **Added:** `js/clipboard.js`, `js/collab/invite.js`, `url-schemes` wrap/unwrap helpers + external-link awareness in `dispatchUrl`, the `#link=` boot bridge, host-verify challenge/response, `showInviteDialog`, `openUrl` handlers in Text + Paint, the "hosted by ✓" display.

## Non-goals

- Securing the link-delivery channel (inherent; see threat model).
- Buddies message linkification — deferred follow-up. (Until then, internal URLs reach buddies via the wrapped web link or are routable manually.)
- Hooking the OS clipboard globally. We only touch our copy helper + the PC tab's `copy`/`paste` events.
- Rejoin-by-name / durable room identity; multiple hosts / hand-off / per-recipient links / revocation lists; persisting the secret across reloads.
- AEAD over app payloads beyond DTLS + Trystero password (the forward-secret variant was considered and dropped as over-scope).

## Risks / open items

- **Boot timing.** The `#link=` bridge must run after the app registry is ready but feel immediate; the Connecting… window covers any latency.
- **Paste-unwrap is a deliberate guess.** It rewrites a pasted external link to the internal form, which is wrong if you paste a link into PC intending to *keep* the web form (e.g. authoring a doc for an external audience). Eric accepts this trade for the toy-desktop context. The "routers accept both forms" backstop means routing still works regardless.
- **Document-level copy/paste handlers** must pass through untouched for everything that isn't a recognized internal URL / external `#link=` wrapper — only the clean single-URL case is transformed.
- **Self-asserted screen name.** The ✓ proves possession of `k`'s private key, not a human identity. Worth a tooltip.
- **Fragment hygiene.** `replaceState` strips `#link=` on consume; the secret still briefly exists in the opened-tab URL and wherever the link was pasted — the delivery-channel assumption.
- **Old/foreign links.** `fromExternalLink` / `parseSchemeUrl` return null on anything unrecognized; the bridge silently no-ops so a stray fragment never wedges boot.
