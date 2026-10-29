---
paths:
  - "sdk/net/yorelink.ts"
  - "sdk/net/yorelink/doc.ts"
  - "sdk/net/yorelink/**"
  - "sdk/system/clipboard.ts"
  - "sdk/system/urls.ts"
  - "sdk/gui/internal/widgets/share-status.ts"
  - "apps/text/**"
  - "apps/brush/**"
---

# Sharing / collaboration — host/server Yjs over Trystero

Real-time multiplayer for document apps (Text, Brush) is a **host/server model** layered on Yjs over Trystero. Lives in `sdk/net/yorelink/doc.ts` (the document route, public TypeScript-only) and `sdk/net/yorelink.ts` (the Session programs use, TypeScript and Wren).

- **Transport:** `sdk/net/yorelink/doc.ts` — `joinSession({ roomId, appId, password, role, expectHostPubkey, docName, ydoc, awareness, hooks })`. Owns the Trystero room, the y-protocols sync + awareness channels, the member-list presence, the `connecting → connected → disconnected` state machine (8s connect timeout, live host-presence → auto-recover), and host verification. App-agnostic: the app builds its own Y.Doc shape (Y.Text / Y.Array<stroke>) + Awareness and the editor↔doc binding in its `share.js`.
- **Sessions (programs, shared values):** `sdk/net/yorelink.ts` — `host({ name })` / `join(invite)` → a `Session` over its own Y.Doc on the same `joinSession` transport (Trystero namespace `yore-session`, invite scheme `yorelink:`, which no app opens on a click). `map`/`list`/`text(name)` are `SharedMap`/`SharedList`/`SharedText` of plain JSON values, one handle per name (the Y types are named `m:`/`l:`/`t:`+name so a map and a list may share a name). A peer's write before the host is verified throws (`canEdit`, `waitForHost`). Wren programs are asked once (`yorelink:<program>`). Tests fake only the link: `internal/session-link.ts`'s `sessionMaker` builds a real Session over an in-memory one (`sdk/wren/runtime/test-session.ts`). A new program-facing collab feature (G7's document share included) builds on Session, not a second route.
- **An invite IS an internal URL**, not a room name: `brush:join?s=<secret>&k=<hostpubkey>` (scheme = the app's registry id), routed through the existing `sdk/system/urls.ts` dispatcher to the app's `openUrl`. `sdk/net/yorelink/invite.ts` mints/parses it + holds the crypto — keep it **dependency-light** (no `identity.js`/IDB import) so it loads headless under `bun test`. `sdk/system/clipboard.ts` wraps an internal URL into a portable `…/#link=<enc>` web link on copy and unwraps on paste; `consumeLinkOnBoot` routes a `#link=` at startup.
- **Trust = whoever holds the link.** The secret is the Trystero room `password` (encrypts signaling → MITM-resistant) and seeds an unguessable `roomId = SHA-256("yore-room|"+secret)`; the host pubkey from the link + a nonce challenge/response (`signRoomNonce`/`verifyRoomNonce`) authenticates the host. Peers are read-only until a *verified* host is present.
- **UI:** the `<yore-share-status>` statusbar chip (right-aligned, click toggles) + the `makeShareInfo` dialog (`share-dialogs.js`), which is a **lifecycle-child of its document window** (`parentWin` → closes when the doc closes). No separate "connecting" window — the peer's own window chrome (chip + read-only banner) shows the connecting/disconnected state.
- **Gotcha:** an app's `share.js` must forward the **whole** `onStatusChange` payload to its UI (`hooks.onStatus({ ...s, role })`), never destructure-and-reconstruct — new fields (`participants`, `hostDocName`) get silently dropped, which is how the participant list and peer title went stale.
- **Gotcha:** `yore-window` reads `label` only at build time; to retitle after mount, set `.yore-title-label.firstChild.nodeValue` directly (see Text/Brush `updateTitle` + the peer-title update).

## Debugging a join

Set `localStorage["yore.network.discoveryDebug"]="1"` for room and peer transitions,
`localStorage["yore.network.relayDebug"]="1"` for `[network-relay]` socket/probe
events and `yoreNetRelays.dump()` counters, and
`localStorage["yore.yorelink.debug"]="1"` for `[yorelink]` transport and
app binding logs. Reload after setting the flags. The relay dump separates
socket OPEN from actual event delivery.

To test whether a specific relay is a single point of failure, patch both
desktops before a fresh room join:

```js
const send = WebSocket.prototype.send;
window.__drop = ["relay.nostr.dev.br"];
WebSocket.prototype.send = function (data) {
  if ((window.__drop || []).some((host) => this.url.includes(host))) return;
  return send.call(this, data);
};
```

Clear `window.__drop` between trials. `bun scripts/yorenet-relay-health.ts`
remeasures delivery for the curated list and Trystero's defaults.
