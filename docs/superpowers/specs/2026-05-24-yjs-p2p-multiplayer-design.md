# Yjs-backed multiplayer editing over Trystero

**Status:** design
**Date:** 2026-05-24
**Scope:** v1 substrate + Text (new) + Paint (migration off bespoke protocol)

## Goal

Add seamless, real-time multiplayer editing to document apps by layering Yjs CRDTs on top of the existing p2p network (Trystero/Nostr) without bypassing the system's tray, signaling, or TURN configuration. v1 ships the substrate plus two adopters: Text (new sharing surface) and Paint (rip-and-replace of its bespoke stroke/cursor/backfill protocol).

## Non-goals

- Persistent CRDT state in the VFS. File bodies remain plain text (Text) or PNG dataURL (Paint). Y.Doc is **ephemeral** — created on session start, discarded on session end. Offline edits do not merge across peers on reconnect.
- Adoption by Doc, Sheet, Notes, Stickies, Slide. The substrate is factored for reuse, but their integration is deferred.
- Auto-session from `/Network` browse. Sessions are always opt-in via an explicit Share/Join UI.
- Access control beyond "anyone with the slug." Matches Paint's "trust within a room" posture.
- Snapshot/compaction of long Paint sessions. Y.Array<stroke> grows unbounded for the life of the session; addressed in a follow-up if it bites.

## Architecture

Three pieces:

1. **`vendor/yjs/`** — vendored Yjs and y-protocols, built via the existing `vendor/build.sh` flow.
2. **`js/collab/y-session.js`** — generic, data-type-agnostic Yjs↔Trystero shim. Owns the Trystero room lifecycle, the y-protocols sync handshake, awareness broadcast, and member-list presence.
3. **Per-app glue** in `js/apps/text/share.js` (new) and `js/apps/paint/share.js` (refactored). Each app owns its own Y.Doc shape (Y.Text vs Y.Array<stroke>), its own editor↔Y binding, and its own cursor renderer. Both call into the same `joinSession` API.

```
┌────────────────────────────────────────────────────────────────────┐
│                       js/collab/y-session.js                       │
│  joinSession({slug, appId, ydoc, awareness, hooks}) → { leave }    │
│                                                                    │
│  - getTrystero().joinRoom({appId}, ROOM_PREFIX + slug)             │
│  - makeAction('y-sync')   ←→ y-protocols/sync (steps 1, 2, update) │
│  - makeAction('y-aware')  ←→ y-protocols/awareness                 │
│  - installPresenceProtocol — member list ('who is here')           │
│  - networkState.on(offline) → teardown → hooks.onTeardown()        │
└────────────────────────────────────────────────────────────────────┘
            ▲                                          ▲
            │ Y.Doc(Y.Text)                            │ Y.Doc(Y.Array<stroke>)
            │                                          │
┌───────────┴──────────────┐               ┌──────────┴──────────────┐
│  js/apps/text/share.js   │               │  js/apps/paint/share.js │
│                          │               │                         │
│ - textarea ↔ Y.Text diff │               │ - stroke push to Y.Array│
│ - DOM cursor overlay     │               │ - canvas cursor overlay │
│ - 'Share…' / 'Join…' UI  │               │ - existing 'Share' UI   │
└──────────────────────────┘               └─────────────────────────┘
```

## Components

### `vendor/yjs/`

Built like the other bun-bundled vendors. `vendor/package.json` gains `yjs` and `y-protocols`. `vendor/yjs/build.json` declares the packages and expected exports. `vendor/yjs/entry.mjs` re-exports the surface app code uses:

```js
export * as Y from 'yjs';
export * as syncProtocol from 'y-protocols/sync';
export * as awarenessProtocol from 'y-protocols/awareness';
```

Output `vendor/yjs/yjs.mjs` is the checked-in bundle.

### `js/collab/y-session.js`

Public surface:

```js
joinSession({
  slug,        // string — room identifier within the appId
  appId,       // string — trystero appId (e.g. 'cb-text', 'cb-board')
  ydoc,        // Y.Doc — caller-constructed, preloaded with local content
  awareness,   // Awareness — caller-constructed (new awarenessProtocol.Awareness(ydoc))
  hooks: {
    onMembersChange?: (count, members) => void,
    onTeardown?: () => void,    // fired when network drops or leave() called
  },
}) → { leave: () => Promise<void> }
```

Responsibilities:

- Joins the Trystero room via `getTrystero().joinRoom({ appId }, ROOM_PREFIX + slug)`. Awaits `ensureOnline()` first.
- Creates two actions: `y-sync` (binary sync messages) and `y-aware` (binary awareness updates).
- **Sync handshake.** On every `onPeerJoin`, sends a `syncStep1` to the new peer (sync state vector). On receipt of a sync message, decodes the message type and replies per y-protocols (`syncStep1` → reply with `syncStep2` containing the missing update; `syncStep2` and `update` → `applyUpdate` to local ydoc). Also subscribes to `ydoc.on('update', (update, origin) => …)` and broadcasts to all peers, suppressing rebroadcasts of remote-origin updates.
- **Awareness.** Subscribes to `awareness.on('update', ({ added, updated, removed }, origin) => …)`; broadcasts the changed clients' state. On receipt, calls `awarenessProtocol.applyAwarenessUpdate`.
- **Member list.** Wires `installPresenceProtocol(room, { action: 'presence', build: () => identity })` for the chrome's "who is here" display. Awareness is the cursor channel; presence is the room-membership channel. They overlap but serve different UI surfaces — presence is what Paint's existing member-count UI already consumes, and Text adopts the same.
- **Teardown.** On `networkState` flip to offline, on `leave()`, or on Trystero room failure: leaves the room, fires `onTeardown`, sets local awareness to empty (so peers see us go away).

At-most-one session per appId is **not** enforced by the substrate — the substrate is reentrant. Apps enforce singularity themselves (Paint already does; Text adopts the same rule).

### `js/apps/text/share.js` (new)

Mirrors the shape of `apps/paint/share.js`. Public surface:

```js
isSharing(entry) → bool
currentSlug() → string | null
startSharing(entry, slug, hooks)
stopSharing(entry)
```

Per-window state lives on `entry.share` (same convention as Paint). Owns:

- **Y.Doc construction.** On `startSharing`, builds a fresh `Y.Doc`, populates `yText = ydoc.getText('content')` with the current textarea value (owner side) or empty (joining peer — sync step 2 brings down content), and binds the textarea.
- **Textarea ↔ Y.Text binding.** On `input`, compute the minimal diff between `textarea.value` and the previous snapshot, apply it to `yText` (`yText.delete(start, len)` + `yText.insert(start, inserted)`). On `yText.observe`, walk the delta event (`{ retain, insert, delete }` operations) and apply each op to the textarea while adjusting the local caret position to track shifts (remote insert before the caret moves it right; remote delete before the caret moves it left; deletes spanning the caret clamp it to the deletion start).
- **Cursor overlay.** A `<div class="text-cursors">` absolutely positioned over the textarea. Per-character positioning via a hidden mirror `<div>` (standard textarea-overlay technique — clones textarea's computed style + content up to the cursor offset, reads the offset child's bounding rect). Reads from `awareness.getStates()` each rAF tick; renders one caret + selection rectangle per non-local client with a name label, color hashed from pubkey (reuses Paint's `cursorColorFor`-style helper hoisted to a shared module).
- **Lifecycle.** Subscribes to `hooks.onTeardown` from y-session to tear down the binding and overlay. Owner-side: existing debounced save continues (now reading `yText.toString()` instead of `textarea.value`). Peer-side: no VFS save (transient session window).

### Text app UI changes (`js/apps/text/index.js`)

- Document menu gains **"Share…"** (owner-side, only when window has a backing file). Opens a `customDialog` showing the generated slug + Copy button. Mirrors Paint's existing share dialog shape.
- Document menu (or Start menu) gains **"Join shared text…"**. Opens a `promptDialog` for the slug. On confirm, mounts a fresh Text window with **no `instanceKey`** (per CLAUDE.md app-mount caching modes — no cache key means a fresh window every call) and no VFS path. The window's `document` manifest is omitted so it does not get the document-window chrome treatment (no draft, no rename, no Recents). The title is set to `Editing with <owner-name>` directly. When the session ends, the window is closed and discarded.
- On the owner side, the existing debounced save loop reads from `yText.toString()` while a session is active.
- At-most-one share per app instance (matches Paint).

### Paint migration (`js/apps/paint/share.js`)

Replace, don't rewrite from scratch. The file's shape, public surface, and most lifecycle code stay. Changes:

- **Construct a Y.Doc + Awareness** on `startSharing`. `yArr = ydoc.getArray('strokes')`. Existing strokes already on the canvas don't go into Y.Array — the canvas is reset before joining, and Y will populate it from peers via sync (matches today's "backfill replaces canvas" behavior).
- **Replace `makeAction('stroke')`** — strokes are now `yArr.push([enriched])`. Subscribe to `yArr.observe`; for each insert event with origin ≠ local, call `applyStroke(stroke, entry.baseCtx)` for the new elements.
- **Delete the bespoke backfill** — `makeAction('bfReq')`, `makeAction('bfResp')`, `recvBackfillReq`, `recvBackfillResp`, `requestBackfill`, and the `STROKE_BUFFER_CAP` + `recordStroke` cap logic. Y-protocols sync handles full-history replay on join.
- **Replace `makeAction('cursor')`** — cursor pulses become `awareness.setLocalState({ cursor: { x, y }, user: { pubkey, name } })`, still throttled to 50ms. The rAF cursor canvas loop continues to render, but iterates `awareness.getStates()` instead of the local `entry.share.cursors` Map. Stale eviction is implicit — awareness clients vanish from `getStates()` when their connection is lost (y-protocols/awareness has its own outdated-client logic; `CURSOR_STALE_MS` becomes the awareness `outdatedTimeout`).
- **Keep `installPresenceProtocol('presence')`** for member list. Same wiring as today.
- **Keep `networkState` teardown subscription** (now wired through y-session's `onTeardown` hook).

Net effect on Paint's wire protocol: `stroke`, `bfReq`, `bfResp`, `cursor` actions are gone. New actions: `y-sync`, `y-aware`. `presence` is unchanged. Paint's appId `'cb-board'` and room prefix `'cb-board-'` are unchanged.

## Data flow

### Text (steady state)

1. Owner types → `input` handler diffs textarea against the previous snapshot → applies the diff to `yText` (origin: local).
2. `ydoc.on('update', (update, origin) => …)` fires — y-session broadcasts `update` to all peers via `sendSync({ type: 'update', update })`.
3. Peer receives sync message → `applyUpdate(ydoc, update)` → peer's `yText.observe` fires → peer's binding applies the inverse diff to its textarea.
4. Cursor: `selectionchange` (throttled) → `awareness.setLocalState({ cursor, user })` → broadcast → peers' cursor overlays re-render on next rAF.
5. Owner-side only: debounced save reads `yText.toString()` and writes the VFS body via `writeById`. Peers do not save.

### Paint (steady state)

1. User finishes a stroke → `applyStroke(stroke, baseCtx)` locally → `yArr.push([enriched])`.
2. `yArr.observe` fires on remote peers; for each new insert, `applyStroke(stroke, baseCtx)` on the peer's canvas.
3. Cursor: `pointermove` (50ms throttled) → `awareness.setLocalState(...)` → broadcast. Cursor canvas rAF loop reads from `awareness.getStates()`.
4. No periodic save change — Paint's existing PNG-dataURL save fires from the canvas as today; the canvas is the source of truth on disk.

### Late join (both apps)

Peer calls `joinSession` → trystero room joined → `onPeerJoin` fires for the host → host sends `syncStep1` → peer responds with `syncStep2` containing its (empty) state vector → host sends an `update` containing the full Y.Doc state → peer applies → observer fires for every element → editor renders.

## Lifecycle

| Event | Substrate response | App-side response |
|---|---|---|
| `joinSession` called | join room, run handshake, install presence | bind editor to Y.Doc |
| Peer joins | sync step 1 → 2 → update | observer fires; remote content renders |
| Local edit | `ydoc.update` broadcast | n/a |
| Remote edit | `applyUpdate` | observer fires; editor reflects change |
| Local cursor | awareness broadcast | n/a |
| Remote cursor | awareness `update` event | cursor overlay re-renders |
| `networkState → offline` | leave room, fire `onTeardown` | tear down binding + overlay; close peer window |
| `leave()` called | leave room, fire `onTeardown` | same as above |
| Last peer leaves | (no special handling) | owner stays in session with Y.Doc intact |
| Owner closes window | `leave()` called from window-close hook | peers' `onTeardown` fires → "Session ended" toast + window close |

## Identity, security, and trust

- Each peer's awareness state carries `user: { pubkey, name, color }`. `pubkey` is the Ed25519 signing pubkey from `js/identity.js`. `name` is `screenName`. `color` is hashed from pubkey (deterministic).
- Awareness state is **not** signed — same posture as Paint today ("trust within a room"). Anyone with the slug can join, claim any name, and submit Yjs updates. Acceptable for v1 by design.
- The slug is the only auth boundary. Slugs are user-entered free text, sanitized to `[a-z0-9-]+` before being joined to the room prefix — same convention as Paint's existing share dialog (`apps/paint/index.js:openShareDialog`). Text's share dialog adopts the same shape, with a per-window memory of the last-typed slug so the dialog repopulates on reopen.
- `screenName` may be null if the user has not signed into Buddies. Both apps fall back to a placeholder ("Anonymous" or the short pubkey prefix) when broadcasting awareness, matching Paint's existing behavior.

## Failure modes

- **Sync handshake races.** Two peers joining within the same Trystero `onPeerJoin` tick both initiate sync. Y-protocols handles this — duplicate `syncStep1` replies and idempotent `applyUpdate` mean the worst case is a few extra messages.
- **Same pubkey, two tabs.** Two windows for the same identity share a pubkey but have distinct Awareness `clientID`s — they show up as two cursors. Acceptable; matches today's Paint behavior.
- **Network drop mid-session.** Substrate's `networkState` subscription fires `onTeardown` synchronously. Apps clean up state. Re-dialing rejoins requires the user to re-click Share/Join — sessions do not auto-resume (matches Paint).
- **Slow joiner.** Late peer applies a large `update` containing the full history. For Text the cost is trivial; for Paint a long board's strokes paint sequentially. v1 paints them all synchronously on the observer event — measured-ok in practice for boards under ~1k strokes. Chunking over rAF is a follow-up if a user hits a wall.
- **Y.Doc memory.** Y.Doc state grows monotonically within a session (no GC of deleted content on the wire). Sessions end when the window closes, so the Y.Doc is reclaimed. No long-term growth.

## Testing

Manual via two Playwright browser tabs against the running dev server. For each app:

1. Tab A creates a session, shares the slug. Tab B joins.
2. Type/draw in A → verify appearance in B within ~100ms.
3. Type/draw in B → verify appearance in A.
4. Move cursor in A → verify cursor renders in B with name + color.
5. Disconnect network in A → verify both windows tear down cleanly.
6. Close A's window → verify B sees "session ended."
7. Paint specifically: late-join after ~50 strokes; verify B sees the full history.

No automated tests — repo has none.

## Out of scope (v1)

- Y.Array history compaction / snapshot
- Doc, Sheet, Notes, Stickies, Slide adoption (substrate ready)
- /Network browse as a session entry point
- ACLs / private rooms / signed updates
- Persistent CRDT state in the VFS (offline-merge support)
- Visual treatment in the doc-window chrome beyond a member-count badge (the existing Paint pattern is the bar to clear)

## Build sequence

The implementation plan (next document) will sequence roughly:

1. Vendor Yjs + y-protocols (build.json, entry.mjs, run vendor/build.sh).
2. Build `js/collab/y-session.js` against a throwaway test page; verify sync + awareness end-to-end with two tabs.
3. Build `js/apps/text/share.js` + Text UI changes (Share / Join menu entries, transient peer window).
4. Verify Text multiplayer with two tabs.
5. Migrate Paint off bespoke protocol onto `joinSession`. Delete the dead wire actions.
6. Verify Paint multiplayer with two tabs, including late join.
