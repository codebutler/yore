# Yjs P2P Multiplayer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add seamless real-time multiplayer editing to the Text app (new) and migrate Paint off its bespoke stroke/cursor protocol, layering Yjs CRDTs on top of the existing Trystero p2p network.

**Architecture:** Vendor Yjs + y-protocols. Build a generic `js/collab/y-session.js` shim that joins a Trystero room, runs a sync handshake (state-vector exchange + update broadcast), maintains awareness (in-text cursors), and uses the existing `installPresenceProtocol` for the chrome's "who is here" member list. Per-app `share.js` modules construct their own Y.Doc shape (Y.Text for Text, Y.Array<stroke> for Paint) and own the editor↔Y binding + cursor rendering.

**Tech Stack:** Yjs 13.x, y-protocols 1.x, Trystero (nostr signaling, already vendored), vanilla ES modules. No build step for app code (only `vendor/build.sh` for npm deps). No automated tests — verification is manual via two Playwright browser tabs against the dev server.

**Spec:** `docs/superpowers/specs/2026-05-24-yjs-p2p-multiplayer-design.md`

**Important project conventions** (from `CLAUDE.md`):

- Vanilla ES modules served as static files. No build for app code. Edits to `js/` are picked up by a normal browser reload (dev server sends `Cache-Control: no-store`).
- No automated test framework. Verification is visual — load two tabs against the running dev server and confirm the behavior.
- **Don't start a dev server.** Eric usually has one running. If you need the URL, ask. For Playwright steps, point Playwright at the existing dev-server URL.
- App code lives in `js/apps/<name>/{index.js, template.html, style.css}`. Per-app CSS wraps rules in `@scope (cb-window[app="<id>"]) { ... }`.
- **No cross-app imports.** Apps must not import from sibling `js/apps/<other>/*` modules. Shared code is hoisted to `js/<name>.js`.
- UI primitives have helpers — use `customDialog`/`promptDialog`/`alertDialog` from `js/dialog.js`, not `window.alert/confirm/prompt`. Use `paintGlyph` / `px-` icon classes, never emoji or text characters as icons.
- Use `bunx`, not `npx`. For typecheck: `bunx tsc -p jsconfig.json`.
- Use the `ScheduleSave` / debounced-save pattern; never write to the VFS on every keystroke.
- Selection uses `.is-selected` not `.selected`.
- Cursor CSS uses `var(--cursor-pointer)` etc., not bare `pointer`.

---

## File Structure

**New files:**

- `vendor/yjs/build.json` — vendor build declaration
- `vendor/yjs/entry.mjs` — re-export surface
- `vendor/yjs/yjs.mjs` — bundled output (produced by `vendor/build.sh`, checked in)
- `vendor/yjs/SOURCE.md` + `vendor/yjs/LICENSE` — auto-generated
- `js/collab/y-session.js` — generic Yjs↔Trystero shim, ~250 lines
- `js/cursor-colors.js` — small shared helper (`cursorColorForPubkey(pubkey) → string`) hoisted from Paint so Text can reuse without cross-app import
- `js/apps/text/share.js` — Text-specific glue (Y.Doc lifecycle, textarea↔Y.Text binding, DOM cursor overlay), ~250 lines

**Modified files:**

- `vendor/package.json` — append `yjs` and `y-protocols` dependencies
- `js/apps/text/template.html` — add share-dialog template + cursor overlay container
- `js/apps/text/style.css` — share UI + cursor overlay styles
- `js/apps/text/index.js` — Share / Join menu items in the document menu, transient peer window flow, owner-side save reads from yText
- `js/apps/paint/share.js` — replace makeAction('stroke')/('bfReq')/('bfResp')/('cursor') with `joinSession` + Y.Array<stroke> + awareness
- `js/apps/paint/index.js` — minor: rename / remove dead helpers tied to the deleted wire actions; update `broadcastStroke` call site

---

## Task 1: Vendor Yjs + y-protocols

**Files:**
- Modify: `vendor/package.json`
- Create: `vendor/yjs/build.json`
- Create: `vendor/yjs/entry.mjs`
- Output: `vendor/yjs/yjs.mjs`, `vendor/yjs/SOURCE.md`, `vendor/yjs/LICENSE` (auto-generated)

- [ ] **Step 1: Add deps to `vendor/package.json`**

Open `vendor/package.json`. The current shape:

```json
{
  "$comment": "Shared dep manifest for vendor/*/ subdirs that bundle via bun. Each sub-vendor declares its own entry.mjs which re-exports the surface its app code needs; vendor/build.sh runs `bun install` once and then `bun build` per sub-vendor. Bundled output (e.g. web-llm/web-llm.mjs) is checked in — pc has no app-level build step.",
  "name": "pc-vendor",
  "private": true,
  "type": "module",
  "dependencies": {
    "@mlc-ai/web-llm":     "0.2.83",
    "@browser-ai/web-llm": "2.1.7",
    "@trystero-p2p/nostr": "0.24.0",
    "ai":                  "6.0.0",
    "zod":                 "4.0.5"
  }
}
```

(Some of those keys may have moved — preserve whatever's there.) Add two new dependency entries, pinned to the latest stable. Use `bun pm view yjs version` from `vendor/` to confirm current versions, or pick the most recent 13.x / 1.x:

```json
"dependencies": {
  "...": "...",
  "y-protocols":         "1.0.6",
  "yjs":                 "13.6.27"
}
```

Use whatever exact pin `bun pm view` reports. Keep the alphabetical ordering inside the object so the diff is clean.

- [ ] **Step 2: Create `vendor/yjs/build.json`**

```json
{
  "packages": ["yjs", "y-protocols"],
  "expects": ["Y", "syncProtocol", "awarenessProtocol"]
}
```

Do NOT add `tsNoCheck: true` yet — leave it off and only flip if `bunx tsc -p jsconfig.json` complains in step 5.

- [ ] **Step 3: Create `vendor/yjs/entry.mjs`**

```js
// Re-export surface for js/collab/y-session.js and app modules. We
// expose three namespaces:
//   Y                  — yjs core (Doc, Text, Array, applyUpdate,
//                        encodeStateAsUpdate, encodeStateVector, …)
//   syncProtocol       — y-protocols/sync (writeSyncStep1, etc.). Not
//                        currently used by y-session.js (we do the
//                        equivalent state-vector dance with Y.* helpers
//                        directly), but re-exported so future apps can
//                        adopt the canonical handshake without
//                        re-vendoring.
//   awarenessProtocol  — y-protocols/awareness (Awareness class,
//                        encodeAwarenessUpdate, applyAwarenessUpdate,
//                        removeAwarenessStates).
// Bundled (with all transitive deps inlined) into vendor/yjs/yjs.mjs
// by vendor/build.sh.

import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';

export { Y, syncProtocol, awarenessProtocol };
```

- [ ] **Step 4: Run vendor build**

```bash
vendor/build.sh
```

Expected: `[vendor] ── yjs ──────…` log line, then the export verifier succeeds (`expects` list matches), then `SOURCE.md` + `LICENSE` get written. The final line for yjs prints the byte size of `vendor/yjs/yjs.mjs`. The bundle should be a few hundred KB (Yjs + y-protocols + transitive lib0).

If the build fails because `node_modules/yjs/LICENSE` (or `y-protocols/LICENSE`) lives at a different filename (some packages use `LICENSE.md`), check the candidates the build script tries (`LICENSE`, `LICENSE.md`, `LICENSE.txt`); add a fallback only if needed.

- [ ] **Step 5: Verify the bundle typechecks**

```bash
bunx tsc -p jsconfig.json
```

Expected: clean output (no errors). If you see errors mentioning `vendor/yjs/yjs.mjs`, the bundle's JSDoc isn't checking clean against `checkJs`. Edit `vendor/yjs/build.json` to:

```json
{
  "packages": ["yjs", "y-protocols"],
  "expects": ["Y", "syncProtocol", "awarenessProtocol"],
  "tsNoCheck": true
}
```

Re-run `vendor/build.sh` and `bunx tsc -p jsconfig.json` to confirm clean.

- [ ] **Step 6: Smoke test the bundle in a browser tab**

Add a temporary script tag to `index.html` (or use a scratch `.html` you delete after) to verify the bundle loads in the browser:

```html
<script type="module">
  import { Y, awarenessProtocol } from './vendor/yjs/yjs.mjs';
  const d = new Y.Doc();
  d.getText('t').insert(0, 'hello');
  console.log('[yjs smoke] text:', d.getText('t').toString());
  console.log('[yjs smoke] update bytes:', Y.encodeStateAsUpdate(d).length);
  const a = new awarenessProtocol.Awareness(d);
  a.setLocalState({ ok: true });
  console.log('[yjs smoke] awareness clientID:', a.clientID);
</script>
```

Load the page in the browser (existing dev server). Open devtools → Console. Expect three log lines: `text: hello`, `update bytes: <small number>`, `awareness clientID: <some uint32>`. **Remove the smoke-test script before committing.**

- [ ] **Step 7: Commit**

```bash
git add vendor/package.json vendor/yjs/
git commit -m "$(cat <<'EOF'
feat(vendor): vendor yjs + y-protocols

Bundled via the standard bun orchestrator (build.json + entry.mjs).
Surface: Y, syncProtocol, awarenessProtocol. Consumers will be
js/collab/y-session.js (sync) and js/apps/{text,paint}/share.js
(per-app Y.Doc shapes + awareness).

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>
EOF
)"
```

---

## Task 2: Skeleton `js/collab/y-session.js` — room lifecycle

**Files:**
- Create: `js/collab/y-session.js`

Build the public surface and the parts that have nothing to do with Yjs yet: room join, ensureOnline, leave(). Subsequent tasks layer sync, awareness, and presence on top.

- [ ] **Step 1: Create the file with the skeleton**

```js
// Generic Yjs↔Trystero session shim. Joins a Trystero room scoped by
// (appId, slug), runs the state-vector handshake on peer-join,
// broadcasts local Y.Doc updates, broadcasts/receives awareness state
// (in-text cursors), and maintains an app-visible member list via
// installPresenceProtocol.
//
// Apps construct their own Y.Doc (with whatever shape — Y.Text,
// Y.Array, etc.) and an Awareness, then hand both in here. The shim
// is data-type-agnostic; what gets sync'd is whatever the Y.Doc holds.
//
// Public surface:
//   joinSession({ slug, appId, ydoc, awareness, hooks }) → { leave }
//
// Apps own:
//   - editor ↔ Y.Doc binding (Y.Text observer / Y.Array observer etc.)
//   - cursor rendering (read from awareness.getStates() on rAF)
//   - at-most-one-session enforcement (the shim is reentrant)
//
// Not signed; "trust within a room" posture. Slug is the only auth
// boundary — matches Paint's model.

import { Y, awarenessProtocol } from '../../vendor/yjs/yjs.mjs';
import { ensureOnline, getTrystero, networkState } from '../network/index.js';
import { installPresenceProtocol } from '../network/presence.js';
import { current as currentIdentity, loadOrCreate as loadIdentity } from '../identity.js';

const ROOM_PREFIX_BY_APP = {
  // appId → room prefix. Keep in sync with each app's historical room
  // naming so a Paint user on the old build can still meet a Paint
  // user on the new build (room names must match exactly).
  'cb-board': 'cb-board-',
  'cb-text':  'cb-text-',
};

function roomNameFor(appId, slug) {
  const prefix = ROOM_PREFIX_BY_APP[appId];
  if (!prefix) throw new Error(`y-session: unknown appId "${appId}"`);
  return prefix + slug;
}

/**
 * @param {{
 *   slug: string,
 *   appId: string,
 *   ydoc: any,
 *   awareness: any,
 *   hooks?: {
 *     onMembersChange?: (count: number, members: Map<string, object>) => void,
 *     onTeardown?: () => void,
 *   },
 * }} opts
 */
export async function joinSession(opts) {
  const { slug, appId, ydoc, awareness, hooks = {} } = opts;
  if (!slug || !appId || !ydoc || !awareness) {
    throw new Error('y-session: slug, appId, ydoc, awareness are required');
  }

  await loadIdentity();
  await ensureOnline();
  const trystero = getTrystero();
  const room = trystero.joinRoom({ appId }, roomNameFor(appId, slug));

  /** @type {Map<string, object>} */
  const members = new Map(); // peerId → { pubkey, screenName, ts }

  let stopped = false;
  let netUnsub = null;
  let presence = null;

  const fireMembers = () => {
    // De-dupe by pubkey (a peer in two tabs = one user). +1 for self.
    const byPubkey = new Set();
    for (const m of members.values()) byPubkey.add(m.pubkey);
    const count = byPubkey.size + 1;
    try { hooks.onMembersChange?.(count, members); } catch (e) {
      console.error('[y-session] onMembersChange threw:', e);
    }
  };

  async function leave() {
    if (stopped) return;
    stopped = true;
    if (netUnsub) { netUnsub(); netUnsub = null; }
    if (presence) { presence.stop(); presence = null; }
    try { room.leave(); } catch {}
    try { hooks.onTeardown?.(); } catch (e) {
      console.error('[y-session] onTeardown threw:', e);
    }
  }

  // Network drop → tear down. Skip the initial fire (prev === undefined).
  netUnsub = networkState.on((next, prev) => {
    if (prev === undefined) return;
    if (prev === 'online' && next !== 'online') leave();
  });

  // Subsequent tasks add sync, awareness, presence here.

  return { leave };
}
```

- [ ] **Step 2: Sanity-check the module loads in the browser**

Add to the smoke-test from Task 1.6 (or re-add temporarily):

```html
<script type="module">
  import { joinSession } from './js/collab/y-session.js';
  console.log('[y-session smoke] module imported:', typeof joinSession);
</script>
```

Expected console output: `module imported: function`. Remove before commit.

- [ ] **Step 3: Commit**

```bash
git add js/collab/y-session.js
git commit -m "$(cat <<'EOF'
feat(collab): skeleton y-session shim — room lifecycle

Joins a Trystero room scoped by (appId, slug), wires the network-state
teardown subscription, and exposes leave(). Sync handshake, awareness,
and presence wired up in follow-on commits.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>
EOF
)"
```

---

## Task 3: y-session sync handshake (state vector + update broadcast)

**Files:**
- Modify: `js/collab/y-session.js`

Implement the Yjs sync semantics. Two wire kinds on the `y-sync` action:

- `{ kind: 'sv', sv: Uint8Array }` — "here's my state vector, send me the diff."
- `{ kind: 'update', update: Uint8Array }` — "apply this update."

On peer-join, send our state vector to the new peer. They respond with the diff we don't have and send us their state vector. We respond with the diff they don't have. Both sides apply. Local edits (origin ≠ 'remote') get broadcast as updates.

This is semantically equivalent to y-protocols/sync step 1/2/update, just expressed with Y.encodeStateVector + Y.encodeStateAsUpdate(doc, sv) directly to keep the wire envelope readable.

- [ ] **Step 1: Add the sync wiring inside `joinSession`, just before `return { leave }`**

Insert this block between the `netUnsub = networkState.on(...)` block and the `return { leave }` line:

```js
  // ── Sync ─────────────────────────────────────────────────────────────
  // Trystero serializes objects via JSON; Uint8Array survives the trip
  // because trystero treats binary fields specially (the nostr strategy
  // base64-encodes them inline). Use action 'y-sync' and pass plain
  // objects containing Uint8Array payloads.
  const [sendSync, recvSync] = room.makeAction('y-sync');

  // Track who we've already sent our state vector to in this session, so
  // we don't re-volley after every reply.
  /** @type {Set<string>} */
  const svSentTo = new Set();

  function sendStateVectorTo(peerId) {
    if (stopped) return;
    try {
      const sv = Y.encodeStateVector(ydoc);
      sendSync({ kind: 'sv', sv }, peerId);
      svSentTo.add(peerId);
    } catch (e) {
      console.warn('[y-session] sendStateVector failed:', e);
    }
  }

  recvSync((msg, peerId) => {
    if (stopped || !msg) return;
    if (msg.kind === 'sv' && msg.sv instanceof Uint8Array) {
      // Reply with the diff they don't have.
      try {
        const diff = Y.encodeStateAsUpdate(ydoc, msg.sv);
        sendSync({ kind: 'update', update: diff }, peerId);
      } catch (e) {
        console.warn('[y-session] reply-with-diff failed:', e);
      }
      // First time we've heard from this peer? Also send our sv so
      // they can reply with what we don't have.
      if (!svSentTo.has(peerId)) sendStateVectorTo(peerId);
    } else if (msg.kind === 'update' && msg.update instanceof Uint8Array) {
      try {
        Y.applyUpdate(ydoc, msg.update, 'remote');
      } catch (e) {
        console.warn('[y-session] applyUpdate failed:', e);
      }
    }
  });

  // Broadcast every local update. origin === 'remote' updates came in
  // via recvSync above; don't echo them back.
  /** @param {Uint8Array} update @param {any} origin */
  const onYUpdate = (update, origin) => {
    if (stopped) return;
    if (origin === 'remote') return;
    try { sendSync({ kind: 'update', update }); }
    catch (e) { console.warn('[y-session] broadcast update failed:', e); }
  };
  ydoc.on('update', onYUpdate);

  // On peer-join, kick the handshake.
  room.onPeerJoin((peerId) => {
    if (stopped) return;
    sendStateVectorTo(peerId);
  });
```

- [ ] **Step 2: Ensure the local update listener gets removed on leave**

Edit the `leave()` function to include the listener removal. Find:

```js
  async function leave() {
    if (stopped) return;
    stopped = true;
    if (netUnsub) { netUnsub(); netUnsub = null; }
    if (presence) { presence.stop(); presence = null; }
    try { room.leave(); } catch {}
    try { hooks.onTeardown?.(); } catch (e) {
      console.error('[y-session] onTeardown threw:', e);
    }
  }
```

Replace with:

```js
  async function leave() {
    if (stopped) return;
    stopped = true;
    if (netUnsub) { netUnsub(); netUnsub = null; }
    if (presence) { presence.stop(); presence = null; }
    try { ydoc.off('update', onYUpdate); } catch {}
    try { room.leave(); } catch {}
    try { hooks.onTeardown?.(); } catch (e) {
      console.error('[y-session] onTeardown threw:', e);
    }
  }
```

Note: `onYUpdate` is declared inside the sync block. Move the `leave()` function definition AFTER the sync block, or declare `onYUpdate` higher up with `let onYUpdate = null;` and assign it inside the block. Cleanest: keep `leave()` declared early but reference `onYUpdate` after-the-fact — JS will hoist via closure as long as `leave()` isn't called before the sync block runs (it isn't; only the network unsub could call it, and that's async). The above pattern relies on closure capture: `onYUpdate` is a `const` declared above `room.onPeerJoin`; `leave()` is defined above it. JS hoists the `const` declaration but not its value — referring to `onYUpdate` in `leave()` BEFORE the sync block runs throws ReferenceError. Since `leave()` only ever runs from event callbacks (network state change, room failure, app-initiated), and those can't fire before joinSession returns and the sync block has executed, the closure is safe at call time. To be explicit, use a forward-declared `let onYUpdateRef = null;` at the top of joinSession and assign inside the sync block; reference `onYUpdateRef` in leave.

For clarity, restructure: declare `let onYUpdate = null;` near the top (alongside `let netUnsub = null;`). Inside the sync block, assign:

```js
  onYUpdate = (update, origin) => {
    if (stopped) return;
    if (origin === 'remote') return;
    try { sendSync({ kind: 'update', update }); }
    catch (e) { console.warn('[y-session] broadcast update failed:', e); }
  };
  ydoc.on('update', onYUpdate);
```

And in `leave()`:

```js
    try { if (onYUpdate) ydoc.off('update', onYUpdate); } catch {}
```

- [ ] **Step 3: Smoke-test sync between two tabs**

Add a temporary scratch page (e.g. `test-y-session.html`) with two textareas that share a Y.Doc:

```html
<!doctype html>
<html><body>
<button id="join">Join</button>
<input id="slug" value="test-1" />
<textarea id="t" rows="10" cols="60"></textarea>
<script type="module">
  import { Y } from './vendor/yjs/yjs.mjs';
  import { joinSession } from './js/collab/y-session.js';
  import { Awareness } from './vendor/yjs/yjs.mjs?ignore'; // not used yet
  const ydoc = new Y.Doc();
  const yText = ydoc.getText('t');
  const ta = document.getElementById('t');
  yText.observe(() => { if (ta.value !== yText.toString()) ta.value = yText.toString(); });
  ta.addEventListener('input', () => {
    ydoc.transact(() => {
      yText.delete(0, yText.length);
      yText.insert(0, ta.value);
    }, 'local');
  });
  document.getElementById('join').onclick = async () => {
    const slug = document.getElementById('slug').value;
    // No awareness yet — just satisfy the API surface temporarily by
    // creating a stub. Real awareness arrives in Task 4.
    const awareness = { on(){}, off(){}, setLocalState(){}, getStates(){return new Map();}, destroy(){} };
    await joinSession({ slug, appId: 'cb-text', ydoc, awareness });
    document.getElementById('join').disabled = true;
  };
</script>
</body></html>
```

Open `http://<dev-server>/test-y-session.html` in two browser tabs. Click "Join" in both. Type in tab A's textarea. Expected: tab B's textarea shows the same text within ~100ms. Type in tab B; tab A reflects it.

If sync isn't working, check the browser console for `[y-session]` warnings, and the Internals app's Network tab to confirm the `y-sync` action is firing.

**Delete `test-y-session.html` before committing.**

- [ ] **Step 4: Commit**

```bash
git add js/collab/y-session.js
git commit -m "$(cat <<'EOF'
feat(collab): y-session sync handshake + update broadcast

State-vector exchange on peer-join, then bidirectional update broadcast
via Y.encodeStateAsUpdate(doc, sv) / Y.applyUpdate. Semantically
equivalent to y-protocols/sync step 1/2/update with a simpler wire
envelope.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>
EOF
)"
```

---

## Task 4: y-session awareness broadcast + receive

**Files:**
- Modify: `js/collab/y-session.js`

Awareness is the in-text-cursor channel. Each peer publishes a small state object (cursor position, selection range, user `{pubkey, name, color}`); changes propagate so other peers can render cursors. The substrate is data-shape-agnostic — it just transports whatever the app puts in `awareness.setLocalState(...)`.

- [ ] **Step 1: Add the awareness wiring inside `joinSession`**

Insert this block AFTER the sync block (after `room.onPeerJoin((peerId) => { sendStateVectorTo(peerId); });`) and BEFORE `return { leave }`:

```js
  // ── Awareness ───────────────────────────────────────────────────────
  const [sendAware, recvAware] = room.makeAction('y-aware');

  /** @param {{added:number[],updated:number[],removed:number[]}} changes @param {any} origin */
  const onAwarenessChange = (changes, origin) => {
    if (stopped) return;
    if (origin === 'remote') return; // don't echo remote-driven changes
    const changedClients = changes.added.concat(changes.updated).concat(changes.removed);
    if (changedClients.length === 0) return;
    try {
      const update = awarenessProtocol.encodeAwarenessUpdate(awareness, changedClients);
      sendAware(update);
    } catch (e) {
      console.warn('[y-session] awareness broadcast failed:', e);
    }
  };
  awareness.on('update', onAwarenessChange);

  recvAware((msg) => {
    if (stopped || !(msg instanceof Uint8Array)) return;
    try {
      awarenessProtocol.applyAwarenessUpdate(awareness, msg, 'remote');
    } catch (e) {
      console.warn('[y-session] applyAwarenessUpdate failed:', e);
    }
  });

  // On peer-join, send our current awareness so the new peer sees us
  // without waiting for our next setLocalState call.
  room.onPeerJoin((peerId) => {
    if (stopped) return;
    const localId = awareness.clientID;
    try {
      const update = awarenessProtocol.encodeAwarenessUpdate(awareness, [localId]);
      sendAware(update, peerId);
    } catch (e) {
      console.warn('[y-session] initial awareness send failed:', e);
    }
  });
```

Note: Trystero's `onPeerJoin` was already wrapped in `js/network/index.js` to fan out to multiple subscribers, so calling it twice (once for sync, once for awareness) is safe. Each call appends a new handler.

- [ ] **Step 2: Remove awareness listener on leave**

Add to `leave()`, alongside the ydoc.off:

```js
    try { if (onAwarenessChange) awareness.off('update', onAwarenessChange); } catch {}
```

Declare `let onAwarenessChange = null;` near the top with the other forward-declared listeners, and change `const onAwarenessChange =` to `onAwarenessChange =` in the block.

- [ ] **Step 3: Set local awareness to null on leave so peers see us go**

Before the `room.leave()` call in `leave()`:

```js
    try { awarenessProtocol.removeAwarenessStates(awareness, [awareness.clientID], 'local'); } catch {}
```

This fires an awareness update for the local client being removed; the substrate's `onAwarenessChange` will already be unsubscribed at that point (no — the order matters; ensure `awareness.off` runs AFTER this `removeAwarenessStates`). Re-order `leave()`:

```js
  async function leave() {
    if (stopped) return;
    stopped = true;
    if (netUnsub) { netUnsub(); netUnsub = null; }
    if (presence) { presence.stop(); presence = null; }
    // Announce we're leaving (fires onAwarenessChange one last time
    // before we unsub it).
    try { awarenessProtocol.removeAwarenessStates(awareness, [awareness.clientID], 'local'); } catch {}
    try { if (onAwarenessChange) awareness.off('update', onAwarenessChange); } catch {}
    try { if (onYUpdate) ydoc.off('update', onYUpdate); } catch {}
    try { room.leave(); } catch {}
    try { hooks.onTeardown?.(); } catch (e) {
      console.error('[y-session] onTeardown threw:', e);
    }
  }
```

- [ ] **Step 4: Smoke-test awareness between two tabs**

Update the scratch `test-y-session.html` (or reuse it) to construct a real Awareness and log received states:

```html
<script type="module">
  import { Y, awarenessProtocol } from './vendor/yjs/yjs.mjs';
  import { joinSession } from './js/collab/y-session.js';
  const ydoc = new Y.Doc();
  const awareness = new awarenessProtocol.Awareness(ydoc);
  awareness.setLocalState({ user: { name: 'tab-' + Math.random().toString(36).slice(2,6) } });
  awareness.on('update', () => {
    console.log('[awareness] states:', [...awareness.getStates().entries()]);
  });
  document.getElementById('join').onclick = async () => {
    await joinSession({ slug: 'test-1', appId: 'cb-text', ydoc, awareness });
    document.getElementById('join').disabled = true;
  };
</script>
```

Open two tabs. Click Join in both. Expected: each tab's console shows `[awareness] states: [[<clientID>, {user: {name: 'tab-xxxx'}}], ...]` with entries for both tabs after they connect.

Delete the scratch HTML before committing.

- [ ] **Step 5: Commit**

```bash
git add js/collab/y-session.js
git commit -m "$(cat <<'EOF'
feat(collab): y-session awareness broadcast + receive

Subscribes to awareness 'update' events from local Awareness, encodes
the changed clients' states via awarenessProtocol.encodeAwarenessUpdate,
and broadcasts on the 'y-aware' Trystero action. On receipt, applies
via applyAwarenessUpdate. Sends our local state on peer-join so new
peers see us immediately.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>
EOF
)"
```

---

## Task 5: y-session presence (member list) + finalize

**Files:**
- Modify: `js/collab/y-session.js`

Awareness is the cursor channel; presence is the room-membership channel. They overlap but serve different UIs — apps' chrome member-count badge consumes presence. Wire `installPresenceProtocol` here so apps don't have to.

- [ ] **Step 1: Add the presence wiring inside `joinSession`**

Insert AFTER the awareness block and BEFORE `return { leave }`:

```js
  // ── Presence (member list) ──────────────────────────────────────────
  // Distinct from awareness — this drives the chrome's "Editing: Alice"
  // badge, not in-text cursors. Same shape Paint has always used.
  presence = installPresenceProtocol(room, {
    action: 'presence',
    build: () => {
      const id = currentIdentity();
      if (!id) return null;
      return {
        pubkey: id.signingPubkey,
        screenName: id.screenName,
        ts: Date.now(),
      };
    },
    recv: (payload, peerId) => {
      if (!payload || !payload.pubkey) return;
      members.set(peerId, {
        pubkey: payload.pubkey,
        screenName: payload.screenName,
        ts: payload.ts || Date.now(),
      });
      fireMembers();
    },
  });

  room.onPeerLeave((peerId) => {
    if (members.delete(peerId)) fireMembers();
  });

  // Initial fire so the app's chrome shows "just me" immediately.
  fireMembers();
```

- [ ] **Step 2: Verify the file compiles**

```bash
bunx tsc -p jsconfig.json
```

Expected: no errors mentioning `js/collab/y-session.js`.

- [ ] **Step 3: Commit**

```bash
git add js/collab/y-session.js
git commit -m "$(cat <<'EOF'
feat(collab): y-session presence wiring (member list)

Wires installPresenceProtocol on the 'presence' action so apps' chrome
member-count badges work without each app duplicating the dance.
Presence is the room-membership channel; awareness is the in-text
cursor channel — they serve different UIs.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>
EOF
)"
```

---

## Task 6: Hoist `cursorColorFor` to a shared module

**Files:**
- Create: `js/cursor-colors.js`
- Modify: `js/apps/paint/share.js`

Both Text and Paint need a "pubkey → color" helper. Paint has one inline; hoist it. Per CLAUDE.md, apps must not cross-import — shared code lives in `js/`.

- [ ] **Step 1: Create `js/cursor-colors.js`**

```js
// Deterministic pubkey → color mapping for multi-user cursor rendering.
// Same palette + hash that Paint's share.js shipped with so existing
// boards keep the same per-user colors after the substrate rewrite.

const CURSOR_COLORS = [
  '#e91e63', '#3f51b5', '#00bcd4', '#ff9800',
  '#9c27b0', '#4caf50', '#795548',
];

export function cursorColorForPubkey(pubkey) {
  let h = 0;
  const s = String(pubkey || '');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return CURSOR_COLORS[Math.abs(h) % CURSOR_COLORS.length];
}
```

- [ ] **Step 2: Replace Paint's inline helper**

In `js/apps/paint/share.js`, find:

```js
const CURSOR_COLORS = ['#e91e63', '#3f51b5', '#00bcd4', '#ff9800', '#9c27b0', '#4caf50', '#795548'];
```

and:

```js
function cursorColorFor(pubkey) {
  let h = 0;
  for (let i = 0; i < pubkey.length; i++) h = (h * 31 + pubkey.charCodeAt(i)) | 0;
  return CURSOR_COLORS[Math.abs(h) % CURSOR_COLORS.length];
}
```

Delete both. Add an import near the top of the file, alongside the other imports:

```js
import { cursorColorForPubkey } from '../../cursor-colors.js';
```

Then replace the one call site (in `renderCursors`):

```js
const color = cursorColorFor(pubkey);
```

with:

```js
const color = cursorColorForPubkey(pubkey);
```

- [ ] **Step 3: Verify Paint still loads**

Open Paint in the browser. Click Share. Confirm the share dialog still works and (if another tab joins) cursor colors still appear. No behavioral change expected.

- [ ] **Step 4: Commit**

```bash
git add js/cursor-colors.js js/apps/paint/share.js
git commit -m "$(cat <<'EOF'
refactor(paint): hoist cursorColorFor to js/cursor-colors.js

Lifts the pubkey-hash → palette helper out of paint/share.js so the
upcoming text/share.js can reuse it without violating the no-cross-app-
imports rule. Same palette + hash as before, so existing boards keep
their per-user colors.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>
EOF
)"
```

---

## Task 7: Text — share dialog markup + Share/Join menu items

**Files:**
- Modify: `js/apps/text/template.html`
- Modify: `js/apps/text/style.css`
- Modify: `js/apps/text/index.js`

Add the UI affordances: a Share menu item in the document menu, a Join menu item, and a `customDialog` template for the share-slug prompt. Mirror Paint's pattern.

- [ ] **Step 1: Add the share-dialog template fragment to `js/apps/text/template.html`**

Open the file. After the existing `<template id="tpl-text">` block, add:

```html
<template id="tpl-text-share">
  <div class="text-share">
    <div class="text-share-row">
      <label for="text-share-name">Session name:</label>
      <input type="text" class="text-share-name" id="text-share-name" autocomplete="off"
             placeholder="e.g. design-sync" />
    </div>
    <p class="text-share-hint">Anyone with this name can join. Lowercase letters, numbers and hyphens only.</p>
    <div class="text-share-buttons">
      <button type="button" class="text-share-cancel">Cancel</button>
      <button type="button" class="text-share-go">Share</button>
    </div>
  </div>
</template>
```

- [ ] **Step 2: Add CSS for the share dialog and a member-count badge**

Open `js/apps/text/style.css`. Inside the existing `@scope (cb-window[app="text"]) { ... }` block, add:

```css
  .text-share {
    display: flex; flex-direction: column;
    gap: 12px; padding: 14px 16px;
    min-width: 280px;
  }
  .text-share-row { display: flex; align-items: center; gap: 8px; }
  .text-share-row label { font-family: VT323, monospace; }
  .text-share-row input {
    flex: 1; font-family: VT323, monospace;
    background: var(--bg-input); color: rgb(var(--c-fg));
    border: 1px solid rgb(var(--c-fg) / 0.3);
    padding: 4px 6px;
  }
  .text-share-hint {
    margin: 0; opacity: 0.7;
    font-family: VT323, monospace; font-size: 14px;
  }
  .text-share-buttons {
    display: flex; justify-content: flex-end; gap: 8px;
  }

  /* Status-bar member badge while sharing. Sits in the cb-statusbar
     row alongside the existing line/col/word/char chips. */
  .text-share-info {
    display: inline-flex; align-items: center; gap: 4px;
    padding: 0 6px; margin-right: 6px;
    border: 1px solid rgb(var(--c-accent) / 0.6);
    background: rgb(var(--c-accent) / 0.1);
    color: rgb(var(--c-fg));
    font-family: VT323, monospace;
  }
  .text-share-info[hidden] { display: none; }
```

The cursor-overlay CSS comes in Task 9.

- [ ] **Step 3: Add a member-count slot to the statusbar**

In `js/apps/text/template.html`, find the `<cb-statusbar>` element inside `<template id="tpl-text">`. Add a new span as the first child of the statusbar:

```html
<span class="text-share-info" hidden>
  <span class="px-icon px-users"></span>
  <span class="text-share-count">0</span>
</span>
```

(`px-users` exists in `css/icons.css` — verify with `grep '\.px-users' css/icons.css`. If it doesn't, swap for `px-user-multiple` or another close glyph.)

- [ ] **Step 4: Add Share + Join menu wiring to `js/apps/text/index.js`**

The document menu items come from `js/document-window.js` via the `manifest.document` block plus per-app extensions. Read the top of `js/document-window.js` to confirm the extension hook the other apps use. Specifically look for how Doc or Paint adds extra menu items (`extraMenuItems`, `menuExtras`, or similar). Use the same hook.

If `document-window.js` does NOT expose an extension hook for extra menu items yet, you can either:

1. **(Preferred)** Add an `extraMenuItems` field to the `document` manifest, supported by `installDocumentMenu` (or wherever the menu is built in `document-window.js`). The field is an array of `{ label, action }` objects appended to the standard menu. Update both Text's manifest below AND `document-window.js` to consume the field. Keep the change minimal — one extension point that all document apps can use.
2. **(Fallback)** Add a non-document-menu launcher: a button or shortcut. Avoid this — the standard place for app actions is the document menu.

Implement option 1. Update `js/apps/text/index.js`'s `textDocumentCfg` to include `extraMenuItems`:

```js
  const textDocumentCfg = {
    type: 'txt',
    appLabel: 'Text',
    fileIcon: 'px-file-text',
    folderIcon: 'px-file-text',
    draftBody: { type: 'txt', creator: 'text', body: '' },
    open: (p) => show(p),
    extraMenuItems: (win) => [
      { type: 'separator' },
      {
        label: isSharing(win._instance) ? 'Stop Sharing' : 'Share…',
        action: () => onShareClick(win._instance),
      },
      {
        label: 'Join shared text…',
        action: () => onJoinClick(),
      },
    ],
  };
```

(`isSharing` and `onShareClick` / `onJoinClick` are placeholder names — wire to the share.js exports in Task 8. For this task, stub them so the menu items appear and clicking them logs a TODO; concrete handlers come next.)

Add stub handlers near the bottom of the `create()` factory (before `return { show, hide, ... }`):

```js
  // Stubs — replaced with real implementations in Task 8.
  function isSharing(_entry) { return false; }
  async function onShareClick(_entry) {
    console.log('[text] Share clicked (Task 8 will wire this up)');
  }
  async function onJoinClick() {
    console.log('[text] Join clicked (Task 8 will wire this up)');
  }
```

- [ ] **Step 5: Verify the menu items appear**

Open Text. Open a file. Click the title bar to open the document menu. Confirm "Share…" and "Join shared text…" appear at the bottom of the menu. Clicking either logs the stub message.

- [ ] **Step 6: Commit**

```bash
git add js/apps/text/template.html js/apps/text/style.css js/apps/text/index.js js/document-window.js
git commit -m "$(cat <<'EOF'
feat(text): share/join menu items + share-dialog scaffolding

Adds Share… and Join shared text… to Text's document menu via a new
extraMenuItems field on the document manifest (consumed by
document-window.js). Statusbar gains a member-count badge that stays
hidden until a session starts. Real handlers land in the next commit.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>
EOF
)"
```

---

## Task 8: `js/apps/text/share.js` — Text's share module

**Files:**
- Create: `js/apps/text/share.js`
- Modify: `js/apps/text/index.js`

The Text-side glue: owns the Y.Doc, Awareness, textarea↔Y.Text binding, slug dialog, and transient peer windows. Cursor overlay arrives in Task 9.

- [ ] **Step 1: Create `js/apps/text/share.js`**

```js
// Text's sharing surface. Owns the Y.Doc + Awareness lifecycle, the
// textarea↔Y.Text binding, the slug dialog, and the transient peer
// window. Hands sync transport off to js/collab/y-session.js.
//
// At most one share per process — matches Paint's posture. Trying to
// share a second window while one is active leaves the first.

import { Y, awarenessProtocol } from '../../../vendor/yjs/yjs.mjs';
import { joinSession } from '../../collab/y-session.js';
import { current as currentIdentity, loadOrCreate as loadIdentity } from '../../identity.js';
import { customDialog, promptDialog } from '../../dialog.js';
import { loadTemplate } from '../../template-loader.js';
import { networkState } from '../../network/index.js';

const APP_ID = 'cb-text';

// At most one Text window may be sharing globally.
let sharedEntry = null;
/**
 * @type {{
 *   slug: string,
 *   ydoc: any,
 *   yText: any,
 *   awareness: any,
 *   session: { leave: () => Promise<void> },
 *   lastSnapshot: string,
 *   memberCount: number,
 *   handlers: { onInput: () => void, onObserve: (event: any) => void },
 *   hooks: object,
 * } | null}
 */
let session = null;

export function isSharing(entry) {
  return sharedEntry === entry && session !== null;
}

export function currentSlug() {
  return session?.slug || null;
}

// Read the current owner-side text from the Y.Text. Used by the
// debounced VFS save in index.js so saves reflect collaborative
// edits, not just the textarea (which only the owner sees).
export function currentText(entry) {
  if (sharedEntry !== entry || !session) return null;
  return session.yText.toString();
}

// ── Slug sanitation (mirrors Paint) ────────────────────────────────────
function sanitizeSlug(raw) {
  return String(raw || '')
    .trim().toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// ── Public API ─────────────────────────────────────────────────────────

// Open the share-slug dialog. On confirm, start a session as owner.
export async function openShareDialog(entry, getLastSlug, setLastSlug) {
  if (sharedEntry === entry) {
    await stopSharing(entry);
    return;
  }
  const dlg = await customDialog({
    title: 'Share Text',
    body: () => loadTemplate('js/apps/text/template.html', 'tpl-text-share'),
    width: 360,
  });
  const root = dlg.bodyEl;
  const input = root.querySelector('.text-share-name');
  input.value = getLastSlug() || '';
  root.querySelector('.text-share-cancel').addEventListener('click', () => dlg.close());
  root.querySelector('.text-share-go').addEventListener('click', async () => {
    const slug = sanitizeSlug(input.value);
    dlg.close();
    if (!slug) return;
    setLastSlug(slug);
    try {
      await startSharing(entry, slug);
    } catch (e) {
      console.error('[text/share] start failed:', e);
    }
  });
  setTimeout(() => input.focus(), 40);
}

// Open the join-slug prompt. On confirm, mount a transient peer
// window via the supplied factory (avoids cross-importing Text's
// own mount logic into this module).
export async function openJoinDialog(mountPeerWindow) {
  const slug = await promptDialog('Session name to join?', {
    title: 'Join shared text',
    okLabel: 'Join',
  });
  const clean = sanitizeSlug(slug);
  if (!clean) return;
  try { await mountPeerWindow(clean); }
  catch (e) { console.error('[text/share] join failed:', e); }
}

// Start sharing `entry`'s textarea on `slug`. Builds a Y.Doc seeded
// with the current textarea content (owner) or empty (peer — see
// startPeerSession below); binds the textarea; joins the session.
export async function startSharing(entry, slug, hooks = {}) {
  if (sharedEntry && sharedEntry !== entry) await stopSharing(sharedEntry);
  if (sharedEntry === entry && session && session.slug === slug) return;
  if (session) await leaveSession();

  await loadIdentity();
  const ydoc = new Y.Doc();
  const yText = ydoc.getText('content');
  const initial = entry.area.value;
  if (initial) {
    ydoc.transact(() => { yText.insert(0, initial); }, 'local-init');
  }
  const awareness = new awarenessProtocol.Awareness(ydoc);
  setLocalAwarenessUser(awareness);

  await beginSession(entry, slug, ydoc, yText, awareness, hooks);
  if (typeof hooks.onStart === 'function') {
    try { hooks.onStart(slug); } catch (e) { console.error('[text/share] onStart threw:', e); }
  }
}

// Start a peer session — joins WITHOUT seeding the Y.Text; sync step
// 2 will populate it from the owner.
export async function startPeerSession(entry, slug, hooks = {}) {
  if (sharedEntry && sharedEntry !== entry) await stopSharing(sharedEntry);
  if (session) await leaveSession();

  await loadIdentity();
  const ydoc = new Y.Doc();
  const yText = ydoc.getText('content');
  const awareness = new awarenessProtocol.Awareness(ydoc);
  setLocalAwarenessUser(awareness);

  await beginSession(entry, slug, ydoc, yText, awareness, hooks);
}

export async function stopSharing(entry) {
  if (sharedEntry !== entry) return;
  const hooks = session?.hooks;
  await leaveSession();
  if (typeof hooks?.onStop === 'function') {
    try { hooks.onStop(); } catch (e) { console.error('[text/share] onStop threw:', e); }
  }
}

// ── Internals ──────────────────────────────────────────────────────────

function setLocalAwarenessUser(awareness) {
  const id = currentIdentity();
  awareness.setLocalState({
    user: {
      pubkey: id?.signingPubkey || 'anon',
      name: id?.screenName || 'Anonymous',
    },
  });
}

async function beginSession(entry, slug, ydoc, yText, awareness, hooks) {
  sharedEntry = entry;

  const onInput = () => {
    if (!session) return;
    const next = entry.area.value;
    diffApply(yText, session.lastSnapshot, next);
    session.lastSnapshot = next;
  };
  const onObserve = (event) => {
    if (!session) return;
    // Walk the delta; rebuild a target string and reset textarea +
    // caret. (Simple impl — fine for v1; a smarter impl would only
    // splice the changed range.)
    const next = yText.toString();
    if (entry.area.value === next) return;
    const before = entry.area.selectionStart;
    const after = entry.area.selectionEnd;
    const delta = event.changes?.delta || [];
    const [newBefore, newAfter] = adjustCaretAcrossDelta(before, after, delta);
    entry.area.value = next;
    try { entry.area.setSelectionRange(newBefore, newAfter); } catch {}
    session.lastSnapshot = next;
  };

  entry.area.addEventListener('input', onInput);
  yText.observe(onObserve);

  const handlers = { onInput, onObserve };
  session = {
    slug, ydoc, yText, awareness,
    session: null,
    lastSnapshot: entry.area.value,
    memberCount: 1,
    handlers,
    hooks,
  };

  session.session = await joinSession({
    slug, appId: APP_ID, ydoc, awareness,
    hooks: {
      onMembersChange: (count) => {
        if (!session) return;
        session.memberCount = count;
        if (typeof hooks.onMembersChange === 'function') {
          try { hooks.onMembersChange(count); } catch {}
        }
      },
      onTeardown: () => {
        if (sharedEntry) {
          const e = sharedEntry;
          leaveSession().then(() => {
            if (typeof hooks.onStop === 'function') { try { hooks.onStop(); } catch {} }
          });
        }
      },
    },
  });
}

async function leaveSession() {
  if (!session) return;
  const { ydoc, awareness, handlers } = session;
  try { sharedEntry?.area.removeEventListener('input', handlers.onInput); } catch {}
  try { session.yText.unobserve(handlers.onObserve); } catch {}
  try { await session.session.leave(); } catch {}
  try { awareness.destroy(); } catch {}
  try { ydoc.destroy(); } catch {}
  session = null;
  sharedEntry = null;
}

// Apply the minimal diff between prev and next to yText. Walks from
// both ends to find the common prefix + suffix.
function diffApply(yText, prev, next) {
  if (prev === next) return;
  let start = 0;
  const minLen = Math.min(prev.length, next.length);
  while (start < minLen && prev.charCodeAt(start) === next.charCodeAt(start)) start++;
  let endPrev = prev.length, endNext = next.length;
  while (endPrev > start && endNext > start
         && prev.charCodeAt(endPrev - 1) === next.charCodeAt(endNext - 1)) {
    endPrev--; endNext--;
  }
  const delLen = endPrev - start;
  const insStr = next.slice(start, endNext);
  yText.doc.transact(() => {
    if (delLen > 0) yText.delete(start, delLen);
    if (insStr) yText.insert(start, insStr);
  }, 'local');
}

// Walk a Y.Text delta event and adjust [selStart, selEnd] so the local
// caret tracks remote edits. Delta ops: { retain }, { insert: <str> }, { delete: <n> }
function adjustCaretAcrossDelta(selStart, selEnd, delta) {
  let pos = 0;
  let newStart = selStart, newEnd = selEnd;
  for (const op of delta) {
    if (op.retain != null) {
      pos += op.retain;
    } else if (op.insert != null) {
      const insLen = typeof op.insert === 'string' ? op.insert.length : 1;
      if (pos <= newStart) newStart += insLen;
      if (pos <= newEnd) newEnd += insLen;
      pos += insLen;
    } else if (op.delete != null) {
      const delLen = op.delete;
      // Caret strictly before deletion → unchanged
      // Caret inside or after deletion → shift / clamp
      if (newStart > pos) newStart = Math.max(pos, newStart - delLen);
      if (newEnd > pos)   newEnd   = Math.max(pos, newEnd   - delLen);
      // pos stays the same (we don't advance over deleted content)
    }
  }
  return [newStart, newEnd];
}

// Re-arm awareness if network state changes during a session. The
// y-session shim tears the room down on network drop and fires
// onTeardown — which lands at leaveSession() via beginSession's hook
// — so this listener mostly handles the symmetric case (network was
// already offline and just came back; the user has to re-share). No
// auto-rejoin in v1.
networkState.on((next, prev) => {
  if (prev === undefined) return;
  if (prev === 'online' && next !== 'online' && sharedEntry) {
    leaveSession();
  }
});
```

- [ ] **Step 2: Wire `index.js` to call into `share.js`**

Open `js/apps/text/index.js`. At the top imports, add:

```js
import * as share from './share.js';
```

Replace the Task 7 stubs:

```js
  function isSharing(_entry) { return false; }
  async function onShareClick(_entry) {
    console.log('[text] Share clicked (Task 8 will wire this up)');
  }
  async function onJoinClick() {
    console.log('[text] Join clicked (Task 8 will wire this up)');
  }
```

with:

```js
  // Per-entry memory of the last-typed slug for the share dialog.
  function getLastSlug(entry) { return entry?._lastShareSlug || ''; }
  function setLastSlug(entry, slug) { if (entry) entry._lastShareSlug = slug; }

  function isSharing(entry) { return share.isSharing(entry); }

  async function onShareClick(entry) {
    if (!entry) return;
    await share.openShareDialog(
      entry,
      () => getLastSlug(entry),
      (slug) => setLastSlug(entry, slug),
    );
  }

  async function onJoinClick() {
    await share.openJoinDialog(mountPeerWindow);
  }

  // Mount a transient session window for a joining peer. No
  // instanceKey → fresh window each call. No document config → no
  // draft, no rename, no recents.
  async function mountPeerWindow(slug) {
    const win = await mountWindow({
      app: 'text',
      title: 'text-peer:' + slug,
      label: 'Joining ' + slug + '…',
      minimized: true,
      width: 480,
      height: 360,
      body: () => loadTemplate('js/apps/text/template.html', 'tpl-text'),
      setup: (mountedWin) => {
        const entry = {
          win: mountedWin,
          area: null, banner: null,
          lineCol: null, words: null, chars: null,
          saveTimer: null, id: null, path: null,
          isPeer: true,
        };
        mountedWin._instance = entry;
        entry.ready = wirePeerWindow(entry, slug);
      },
    });
    await win._instance.ready;
    showWindowGroup(win);
  }

  async function wirePeerWindow(entry, slug) {
    entry.area    = entry.win.querySelector('.text-area');
    entry.banner  = entry.win.querySelector('.text-banner');
    entry.lineCol = entry.win.querySelector('.text-linecol');
    entry.words   = entry.win.querySelector('.text-words');
    entry.chars   = entry.win.querySelector('.text-chars');
    // Peer window starts empty; sync brings down the owner's content.
    entry.area.readOnly = false;
    if (entry.banner) entry.banner.hidden = true;
    entry.area.addEventListener('input', () => updateStatus(entry));
    document.addEventListener('selectionchange', () => {
      if (document.activeElement === entry.area) updateStatus(entry);
    });
    updateStatus(entry);

    const shareInfo = entry.win.querySelector('.text-share-info');
    const shareCount = entry.win.querySelector('.text-share-count');
    if (shareInfo) shareInfo.hidden = false;
    if (shareCount) shareCount.textContent = '1';

    await share.startPeerSession(entry, slug, {
      onMembersChange: (count) => {
        if (shareCount) shareCount.textContent = String(count);
        // Update the title to reflect who we're with — best-effort
        // from the first non-self member's name.
      },
      onStop: () => {
        // Session ended — close the transient window.
        try { entry.win.dataset.closed = '1'; } catch {}
        hideWindowGroup(entry.win);
      },
    });
  }
```

Also update the owner-side debounced save in `flushSave(entry)` to read from `share.currentText(entry)` when a session is active, falling back to `entry.area.value` otherwise:

Find:

```js
  function flushSave(entry) {
    if (!entry?.area) return;
    if (entry.saveTimer) { clearTimeout(entry.saveTimer); entry.saveTimer = null; }
    if (!isWritablePath(entry.path)) return;
    writeById(entry.id, { type: 'txt', creator: 'text', body: entry.area.value }).catch((e) => {
      console.error('[text] save failed:', e);
    });
  }
```

Replace with:

```js
  function flushSave(entry) {
    if (!entry?.area) return;
    if (entry.saveTimer) { clearTimeout(entry.saveTimer); entry.saveTimer = null; }
    if (entry.isPeer) return; // peer windows don't own the file
    if (!isWritablePath(entry.path)) return;
    const body = share.currentText(entry) ?? entry.area.value;
    writeById(entry.id, { type: 'txt', creator: 'text', body }).catch((e) => {
      console.error('[text] save failed:', e);
    });
  }
```

Wire the member-count badge for the owner window. In `wireTextWindow(entry)`, after the existing setup, add:

```js
    // Member-count badge — hidden until a session starts.
    entry.shareInfo  = entry.win.querySelector('.text-share-info');
    entry.shareCount = entry.win.querySelector('.text-share-count');
```

And in `onShareClick`, after starting the share, the `onMembersChange` hook needs to be passed through. The current implementation goes through `openShareDialog`, so update that call:

```js
  async function onShareClick(entry) {
    if (!entry) return;
    await share.openShareDialog(
      entry,
      () => getLastSlug(entry),
      (slug) => setLastSlug(entry, slug),
    );
    // After the dialog closes, share may or may not have started.
    // The share module fires onMembersChange via the hooks passed
    // into startSharing — but those hooks are passed inside
    // openShareDialog. To get the badge updated, openShareDialog
    // needs to forward the entry's hook callbacks. Easier: have
    // share.js expose a subscriber API and have index.js subscribe
    // once per window.
  }
```

This comment exposes a wrinkle — `openShareDialog` doesn't take an `onMembersChange` hook. Refactor: change `openShareDialog`'s signature to accept hooks, and forward them into `startSharing`:

In `share.js`, change `openShareDialog` to:

```js
export async function openShareDialog(entry, getLastSlug, setLastSlug, hooks = {}) {
  if (sharedEntry === entry) {
    await stopSharing(entry);
    return;
  }
  const dlg = await customDialog({
    title: 'Share Text',
    body: () => loadTemplate('js/apps/text/template.html', 'tpl-text-share'),
    width: 360,
  });
  const root = dlg.bodyEl;
  const input = root.querySelector('.text-share-name');
  input.value = getLastSlug() || '';
  root.querySelector('.text-share-cancel').addEventListener('click', () => dlg.close());
  root.querySelector('.text-share-go').addEventListener('click', async () => {
    const slug = sanitizeSlug(input.value);
    dlg.close();
    if (!slug) return;
    setLastSlug(slug);
    try {
      await startSharing(entry, slug, hooks);
    } catch (e) {
      console.error('[text/share] start failed:', e);
    }
  });
  setTimeout(() => input.focus(), 40);
}
```

And in `index.js`, pass hooks:

```js
  async function onShareClick(entry) {
    if (!entry) return;
    await share.openShareDialog(
      entry,
      () => getLastSlug(entry),
      (slug) => setLastSlug(entry, slug),
      {
        onStart: (slug) => {
          if (entry.shareInfo)  entry.shareInfo.hidden = false;
          if (entry.shareCount) entry.shareCount.textContent = '1';
        },
        onMembersChange: (count) => {
          if (entry.shareCount) entry.shareCount.textContent = String(count);
        },
        onStop: () => {
          if (entry.shareInfo)  entry.shareInfo.hidden = true;
        },
      },
    );
  }
```

- [ ] **Step 3: Verify the file compiles**

```bash
bunx tsc -p jsconfig.json
```

Expected: no errors mentioning Text.

- [ ] **Step 4: Manual smoke test — sharing two Text windows**

Open two browser tabs against the dev server. In tab A: open Text, type "hello world", click the title bar → "Share…". Type a slug like `test-1` and click Share. The member badge appears showing "1". In tab B: open Text, click title bar → "Join shared text…". Enter `test-1`. A new transient window opens. Expected: the textarea fills with "hello world" within ~1s. Type more in tab A; tab B reflects. Type in tab B; tab A reflects. Watch for caret jumps when remote edits land — minor jitter is acceptable for v1; gross misalignment is a bug.

If sync isn't happening, check the browser console for `[y-session]` warnings and the Internals → Network tab for traffic on the `y-sync` action.

- [ ] **Step 5: Commit**

```bash
git add js/apps/text/share.js js/apps/text/index.js
git commit -m "$(cat <<'EOF'
feat(text): multiplayer share/join via Yjs

Adds js/apps/text/share.js with a Y.Doc + Y.Text bound to the textarea,
diff-based local→Yjs updates, delta-walking Yjs→textarea updates with
caret tracking, and the slug dialog. Peer windows mount transient (no
instanceKey, no document chrome) and tear down on session end.

Owner-side debounced save reads from yText.toString() while sharing so
remote edits make it to disk.

Cursor overlay arrives in the next commit.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>
EOF
)"
```

---

## Task 9: Text — DOM cursor overlay

**Files:**
- Modify: `js/apps/text/template.html`
- Modify: `js/apps/text/style.css`
- Modify: `js/apps/text/share.js`

Render remote cursors and selections as DOM overlays positioned on top of the textarea, using a hidden mirror div to compute per-character pixel positions.

- [ ] **Step 1: Add the overlay container to `template.html`**

Inside the existing `<template id="tpl-text">` block, wrap the existing `<textarea class="text-area">` in a `.text-area-wrap` div with the cursor overlay alongside:

Find:

```html
<textarea class="text-area" spellcheck="false"></textarea>
```

Replace with:

```html
<div class="text-area-wrap">
  <textarea class="text-area" spellcheck="false"></textarea>
  <div class="text-cursors" aria-hidden="true"></div>
  <div class="text-cursor-mirror" aria-hidden="true"></div>
</div>
```

- [ ] **Step 2: Add overlay CSS to `style.css`**

Inside `@scope (cb-window[app="text"])`, add:

```css
  .text-area-wrap {
    position: relative;
    flex: 1; display: flex; min-height: 0;
  }
  .text-area-wrap > .text-area {
    flex: 1; position: relative; z-index: 1;
    background: transparent;
  }
  .text-cursors {
    position: absolute; inset: 0;
    pointer-events: none; z-index: 2;
    overflow: hidden;
  }
  .text-cursor {
    position: absolute; width: 2px; height: 1.2em;
    /* color set inline per peer */
  }
  .text-cursor-label {
    position: absolute; transform: translateY(-100%);
    padding: 1px 4px; font-family: VT323, monospace; font-size: 12px;
    color: #fff; white-space: nowrap;
    /* background set inline per peer */
  }
  .text-cursor-selection {
    position: absolute; opacity: 0.25; pointer-events: none;
    /* background set inline per peer */
  }
  .text-cursor-mirror {
    position: absolute; inset: 0;
    visibility: hidden; pointer-events: none;
    white-space: pre-wrap; word-wrap: break-word;
    overflow: hidden;
    /* Computed font/padding/box-sizing copied from the textarea in JS. */
  }
```

The existing `.text-area` styling may set background/border/padding that the wrap-div now needs to inherit from. Inspect the current `style.css` and adjust so the wrap behaves like the old textarea did (flex layout-wise).

- [ ] **Step 3: Add the overlay renderer to `share.js`**

In `share.js`, expand the per-entry state to track overlay nodes and the cursor rAF loop. After the `setLocalAwarenessUser` helper, add:

```js
import { cursorColorForPubkey } from '../../cursor-colors.js';

// ── Cursor overlay ─────────────────────────────────────────────────────

function installCursorOverlay(entry, awareness) {
  const wrap = entry.area.closest('.text-area-wrap');
  if (!wrap) return null;
  const layer  = wrap.querySelector('.text-cursors');
  const mirror = wrap.querySelector('.text-cursor-mirror');
  if (!layer || !mirror) return null;

  copyTextareaStyleToMirror(entry.area, mirror);

  let rafId = null;
  let stopped = false;
  let lastLocalCaret = -1;

  // Push our local caret + selection into awareness whenever it
  // moves. selectionchange fires document-wide; cheap to filter.
  const onSel = () => {
    if (document.activeElement !== entry.area) return;
    const s = entry.area.selectionStart;
    const e = entry.area.selectionEnd;
    if (s === lastLocalCaret) {/* still update for selection range */}
    lastLocalCaret = s;
    const state = awareness.getLocalState() || {};
    awareness.setLocalState({
      ...state,
      cursor: { anchor: s, head: e },
    });
  };
  document.addEventListener('selectionchange', onSel);

  const tick = () => {
    if (stopped) return;
    rafId = requestAnimationFrame(tick);
    render();
  };

  function render() {
    // Re-sync mirror content + scroll on every tick (cheap; the
    // mirror's text content is set in lockstep with the textarea).
    mirror.textContent = entry.area.value;
    mirror.scrollTop = entry.area.scrollTop;
    mirror.scrollLeft = entry.area.scrollLeft;
    // Clear and re-build the overlay.
    const states = awareness.getStates();
    const localId = awareness.clientID;
    const fragment = document.createDocumentFragment();
    for (const [clientId, st] of states) {
      if (clientId === localId) continue;
      const cursor = st?.cursor;
      const user = st?.user;
      if (!cursor || !user) continue;
      const color = cursorColorForPubkey(user.pubkey || String(clientId));
      const { anchor, head } = cursor;
      const a = Math.min(anchor, head), h = Math.max(anchor, head);
      // Caret at head
      const caretRect = positionFor(mirror, h);
      if (caretRect) {
        const caret = document.createElement('div');
        caret.className = 'text-cursor';
        caret.style.left = caretRect.left + 'px';
        caret.style.top  = caretRect.top + 'px';
        caret.style.height = caretRect.height + 'px';
        caret.style.background = color;
        fragment.appendChild(caret);

        const label = document.createElement('div');
        label.className = 'text-cursor-label';
        label.textContent = user.name || 'Anon';
        label.style.left = caretRect.left + 'px';
        label.style.top  = caretRect.top + 'px';
        label.style.background = color;
        fragment.appendChild(label);
      }
      // Selection range
      if (a !== h) {
        const rects = selectionRects(mirror, a, h);
        for (const r of rects) {
          const sel = document.createElement('div');
          sel.className = 'text-cursor-selection';
          sel.style.left   = r.left   + 'px';
          sel.style.top    = r.top    + 'px';
          sel.style.width  = r.width  + 'px';
          sel.style.height = r.height + 'px';
          sel.style.background = color;
          fragment.appendChild(sel);
        }
      }
    }
    layer.replaceChildren(fragment);
  }

  rafId = requestAnimationFrame(tick);

  return () => {
    stopped = true;
    if (rafId) cancelAnimationFrame(rafId);
    document.removeEventListener('selectionchange', onSel);
    layer.replaceChildren();
  };
}

// Copy enough of the textarea's computed style to the mirror that
// per-character positions match. Re-call on resize if you observe drift.
function copyTextareaStyleToMirror(textarea, mirror) {
  const cs = getComputedStyle(textarea);
  const props = [
    'font', 'fontKerning', 'letterSpacing', 'wordSpacing',
    'lineHeight', 'tabSize',
    'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
    'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
    'boxSizing', 'width', 'height',
  ];
  for (const p of props) mirror.style[p] = cs[p];
  mirror.style.borderStyle = 'solid';
  mirror.style.borderColor = 'transparent';
}

// Position of the character boundary at `offset` within the mirror,
// returned in textarea-local coords.
function positionFor(mirror, offset) {
  const text = mirror.textContent;
  // Split mirror into pre + marker + post and read the marker's rect.
  const pre = text.slice(0, offset);
  const post = text.slice(offset);
  mirror.textContent = '';
  mirror.appendChild(document.createTextNode(pre));
  const marker = document.createElement('span');
  marker.textContent = '​'; // zero-width to take a layout slot
  mirror.appendChild(marker);
  mirror.appendChild(document.createTextNode(post));
  const mrect = mirror.getBoundingClientRect();
  const r = marker.getBoundingClientRect();
  // Restore the mirror so the next tick can mutate it freely.
  mirror.textContent = text;
  return {
    left: r.left - mrect.left,
    top:  r.top  - mrect.top,
    height: r.height,
  };
}

// Produce one rect per visual line covering [start, end].
function selectionRects(mirror, start, end) {
  const text = mirror.textContent;
  const pre  = text.slice(0, start);
  const sel  = text.slice(start, end);
  const post = text.slice(end);
  mirror.textContent = '';
  mirror.appendChild(document.createTextNode(pre));
  const span = document.createElement('span');
  span.textContent = sel;
  mirror.appendChild(span);
  mirror.appendChild(document.createTextNode(post));
  const mrect = mirror.getBoundingClientRect();
  const rects = [...span.getClientRects()].map(r => ({
    left:   r.left - mrect.left,
    top:    r.top  - mrect.top,
    width:  r.width,
    height: r.height,
  }));
  mirror.textContent = text;
  return rects;
}
```

Move the `cursorColorForPubkey` import up with the other imports at the top of `share.js`.

In `beginSession`, after the existing `entry.area.addEventListener('input', onInput)` and `yText.observe(onObserve)` lines, install the overlay:

```js
  const teardownOverlay = installCursorOverlay(entry, awareness);
```

Stash it on the session state:

```js
  session = {
    slug, ydoc, yText, awareness,
    session: null,
    lastSnapshot: entry.area.value,
    memberCount: 1,
    handlers,
    teardownOverlay,
    hooks,
  };
```

And tear it down in `leaveSession`:

```js
  try { session.teardownOverlay?.(); } catch {}
```

- [ ] **Step 4: Verify cursors render**

Open two tabs, share/join as in Task 8.4. Click into different positions in each tab's textarea. Expected: each tab shows the other peer's caret as a colored bar with a name label. Make a selection (click-drag) in one tab — expected: a tinted rectangle shows in the other tab.

Known approximations: rendering is on rAF, so cursor lag is one frame. Mirror style copy is one-shot — if the user resizes the window, cursor positions drift until the next mount. Add a resize listener if drift is noticeable; otherwise defer.

- [ ] **Step 5: Commit**

```bash
git add js/apps/text/template.html js/apps/text/style.css js/apps/text/share.js
git commit -m "$(cat <<'EOF'
feat(text): in-text cursor overlay (caret + selection + name)

Renders remote cursors over the textarea using a hidden mirror div for
per-character positioning. Per-peer color (hashed from pubkey), name
label, and selection rectangles. Driven by awareness.getStates() on rAF.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>
EOF
)"
```

---

## Task 10: Text manual verification

**Files:** none

Run the full Text multiplayer test list from the spec.

- [ ] **Step 1: Verify the 7 scenarios from the spec's Testing section**

Confirm the dev server is running (don't start one — ask if you need the URL). Open two browser tabs against it. Run through:

1. Tab A opens a Text file, types content, opens Share dialog, picks slug `text-test`. Member badge shows "1".
2. Tab B opens Text, picks "Join shared text…", enters `text-test`. Within ~1s a new window opens and fills with the content. Both tabs' badges show "2".
3. Type in tab A. Verify tab B reflects within ~100ms.
4. Type in tab B. Verify tab A reflects within ~100ms.
5. Click around in tab A. Verify a caret + name label appears in tab B at the matching position. Drag-select; verify a tinted rectangle.
6. Open the network tray icon in tab A, click Disconnect. Verify both tabs' session windows close cleanly (or the badge hides + the textarea becomes local-only — depends on whether the peer window auto-closes or just tears down the share).
7. In tab A, close the Text window. Verify tab B's transient session window closes (or shows a "session ended" notice).

Note any regressions in single-window Text behavior (saving, draft creation, status bar).

- [ ] **Step 2: Address any regressions**

Fix in place. If issues require non-trivial rework, surface and stop — don't paper over.

- [ ] **Step 3: Commit any fixes**

If you made fixes:

```bash
git add ...
git commit -m "fix(text): <one-line>"
```

---

## Task 11: Paint migration — strokes onto Y.Array

**Files:**
- Modify: `js/apps/paint/share.js`
- Modify: `js/apps/paint/index.js`

Replace Paint's bespoke `makeAction('stroke')` + backfill protocol with Y.Array<stroke>. The existing public surface (`startSharing`, `stopSharing`, `broadcastStroke`, `startCursorLoop`, etc.) stays so `apps/paint/index.js` doesn't need to know.

- [ ] **Step 1: Rewrite `js/apps/paint/share.js`** (read it first)

Read the existing file end-to-end before editing — your rewrite preserves its public surface and lifecycle hooks. Then:

Top of file: add imports for Y, awareness, y-session. Remove the inline `CURSOR_STALE_MS` (we'll lean on awareness's outdated-timeout) and the cursor-broadcast helpers if Task 6 left them.

```js
import { Y, awarenessProtocol } from '../../../vendor/yjs/yjs.mjs';
import { joinSession } from '../../collab/y-session.js';
import { log, warn } from '../buddies/debug.js';
import { current as currentIdentity, loadOrCreate as loadIdentity } from '../../identity.js';
import { applyStroke, newStrokeId } from './strokes.js';
import { cursorColorForPubkey } from '../../cursor-colors.js';
```

Remove the existing `installPresenceProtocol` import (y-session does presence now).

Remove these existing constants:
- `STROKE_BUFFER_CAP` (Y.Array is the history)
- `CURSOR_STALE_MS` (awareness handles outdated)
- `CURSOR_COLORS` + `cursorColorFor` (hoisted in Task 6)

Replace the module-level state block (currently `let sharedEntry`, `let board`) with:

```js
const APP_ID = 'cb-board';

let sharedEntry = null;
/**
 * @type {{
 *   slug: string,
 *   ydoc: any,
 *   yArr: any,
 *   awareness: any,
 *   session: { leave: () => Promise<void> },
 *   yArrObserver: any,
 *   memberCount: number,
 * } | null}
 */
let board = null;
```

Rewrite `startSharing`:

```js
export async function startSharing(entry, slug, hooks) {
  if (sharedEntry && sharedEntry !== entry) await stopSharing(sharedEntry);
  if (sharedEntry === entry && board && board.slug === slug) return;
  if (board) await leaveBoard();

  await loadIdentity();
  const ydoc = new Y.Doc();
  const yArr = ydoc.getArray('strokes');
  const awareness = new awarenessProtocol.Awareness(ydoc);
  setLocalAwarenessUser(awareness);

  sharedEntry = entry;
  entry.share = {
    cursors: new Map(),   // pubkey → { x, y, name, ts } — derived from awareness on demand
    lastCursorSentAt: 0,
    rafId: null,
    hooks: hooks || {},
  };

  // Subscribe to remote strokes BEFORE joining so sync step 2's
  // initial backfill triggers applyStroke for every stroke.
  const yArrObserver = (event, transaction) => {
    if (transaction.origin === 'local') return;
    for (const change of event.changes.added) {
      // change.content holds AbstractType wrappers; for JSON values
      // event.changes.delta is simpler — but for arrays of primitives
      // (.toJSON()) we re-read from the Y.Array directly via the
      // delta op's retain index.
    }
    // Simpler: walk the delta.
    let idx = 0;
    const delta = event.changes?.delta || [];
    for (const op of delta) {
      if (op.retain != null) {
        idx += op.retain;
      } else if (op.insert != null) {
        const items = Array.isArray(op.insert) ? op.insert : [op.insert];
        for (const stroke of items) {
          if (entry.baseCtx) applyStroke(stroke, entry.baseCtx);
        }
        idx += items.length;
      }
      // delete ops aren't expected here (strokes aren't deleted), so
      // we ignore them.
    }
  };
  yArr.observe(yArrObserver);

  const session = await joinSession({
    slug, appId: APP_ID, ydoc, awareness,
    hooks: {
      onMembersChange: (count) => {
        if (!board) return;
        board.memberCount = count;
        entry.share.hooks.onMembersChange?.(count);
      },
      onTeardown: () => {
        if (sharedEntry === entry) {
          leaveBoard().then(() => entry.share.hooks.onStop?.());
        }
      },
    },
  });

  board = {
    slug, ydoc, yArr, awareness, session,
    yArrObserver, memberCount: 1,
  };

  entry.share.hooks.onStart?.(slug);
}
```

Rewrite `stopSharing`:

```js
export async function stopSharing(entry) {
  if (sharedEntry !== entry) return;
  const hooks = entry.share?.hooks;
  await leaveBoard();
  entry.share = null;
  sharedEntry = null;
  hooks?.onStop?.();
}

async function leaveBoard() {
  if (!board) return;
  try { board.yArr.unobserve(board.yArrObserver); } catch {}
  try { await board.session.leave(); } catch {}
  try { board.awareness.destroy(); } catch {}
  try { board.ydoc.destroy(); } catch {}
  board = null;
}
```

Replace `broadcastStroke`:

```js
export async function broadcastStroke(entry, stroke) {
  if (!isSharing(entry) || !board) return;
  const id = currentIdentity();
  const enriched = {
    ...stroke,
    strokeId: stroke.strokeId || newStrokeId(),
    fromPubkey: id?.signingPubkey,
    fromName: id?.screenName,
    ts: Date.now(),
  };
  board.ydoc.transact(() => {
    board.yArr.push([enriched]);
  }, 'local');
}
```

Delete entirely:
- `recordStroke`
- `memberCount` (replaced by `board.memberCount`)
- `requestBackfill`
- the `recvBackfillReq` / `recvBackfillResp` wiring
- the `recvStroke` wiring
- the `recvPresence` wiring (y-session does presence)
- the `members` Map (y-session owns it)
- the existing `networkState.on` block (y-session handles teardown)

Helper for awareness:

```js
function setLocalAwarenessUser(awareness) {
  const id = currentIdentity();
  awareness.setLocalState({
    user: {
      pubkey: id?.signingPubkey || 'anon',
      name: id?.screenName || 'Anonymous',
    },
  });
}
```

Keep `isSharing`, `currentSlug`, `broadcastCursor` (will be rewritten in Task 12), `startCursorLoop` / `stopCursorLoop` (will be rewired in Task 12), `renderCursors` (will be rewritten in Task 12). For this commit, `broadcastCursor` can be a no-op temporarily so the file still compiles — Task 12 wires it up.

- [ ] **Step 2: Verify the file compiles and Paint loads**

```bash
bunx tsc -p jsconfig.json
```

Expected: no Paint errors.

Open Paint. Verify the app launches without console errors. Don't test sharing yet — cursors are broken until Task 12.

- [ ] **Step 3: Two-tab smoke test for strokes**

Open Paint in two tabs. Share/join with a slug. Draw in tab A — verify the stroke appears in tab B. Draw in tab B — verify it appears in tab A. Close tab B; reopen and rejoin — verify all previous strokes replay (sync handshake brings them down).

If strokes don't sync, check the Internals → Network tab for `y-sync` traffic. If they sync but render incorrectly, check `applyStroke`'s expectations vs the stroke object you push (the existing protocol's enriched stroke shape MUST match what applyStroke expects; the migration preserves that).

- [ ] **Step 4: Commit**

```bash
git add js/apps/paint/share.js
git commit -m "$(cat <<'EOF'
refactor(paint): migrate strokes to Y.Array via y-session

Replaces makeAction('stroke')/('bfReq')/('bfResp') with Y.Array<stroke>
backed by joinSession. Y-protocols sync handles full-history backfill
automatically — STROKE_BUFFER_CAP and the bespoke backfill request /
response actions are gone.

Cursor migration arrives in the next commit; broadcastCursor is a
no-op for one step.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>
EOF
)"
```

---

## Task 12: Paint migration — cursors onto Awareness

**Files:**
- Modify: `js/apps/paint/share.js`

Replace the bespoke cursor pulses with awareness. The existing canvas rAF loop stays but reads from `awareness.getStates()` instead of a local Map.

- [ ] **Step 1: Rewrite `broadcastCursor`**

Replace the existing function with:

```js
const CURSOR_THROTTLE_MS = 50;

export function broadcastCursor(entry, x, y) {
  if (!isSharing(entry) || !board) return;
  const now = Date.now();
  if (now - entry.share.lastCursorSentAt < CURSOR_THROTTLE_MS) return;
  entry.share.lastCursorSentAt = now;
  const local = board.awareness.getLocalState() || {};
  board.awareness.setLocalState({
    ...local,
    cursor: { x: x | 0, y: y | 0 },
  });
}
```

- [ ] **Step 2: Rewrite the cursor rAF loop to read from awareness**

Replace `startCursorLoop`, `stopCursorLoop`, `renderCursors` with:

```js
export function startCursorLoop(entry, cursorCanvas) {
  if (!entry.share || entry.share.rafId) return;
  const ctx = cursorCanvas.getContext('2d');
  const tick = () => {
    entry.share.rafId = requestAnimationFrame(tick);
    renderCursors(entry, cursorCanvas, ctx);
  };
  entry.share.rafId = requestAnimationFrame(tick);
}

export function stopCursorLoop(entry, cursorCanvas) {
  if (entry.share?.rafId) cancelAnimationFrame(entry.share.rafId);
  if (entry.share) entry.share.rafId = null;
  if (cursorCanvas) {
    const ctx = cursorCanvas.getContext('2d');
    ctx.clearRect(0, 0, cursorCanvas.width, cursorCanvas.height);
  }
}

function renderCursors(entry, canvas, ctx) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!board) return;
  const localId = board.awareness.clientID;
  for (const [clientId, st] of board.awareness.getStates()) {
    if (clientId === localId) continue;
    const cursor = st?.cursor;
    const user = st?.user;
    if (!cursor || !user) continue;
    const color = cursorColorForPubkey(user.pubkey || String(clientId));
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(cursor.x, cursor.y);
    ctx.lineTo(cursor.x + 10, cursor.y + 4);
    ctx.lineTo(cursor.x + 4, cursor.y + 10);
    ctx.closePath();
    ctx.fill();
    const name = user.name || '';
    if (name) {
      ctx.font = '11px VT323, monospace';
      ctx.textBaseline = 'top';
      const w = ctx.measureText(name).width + 6;
      ctx.fillStyle = color;
      ctx.fillRect(cursor.x + 10, cursor.y + 10, w, 14);
      ctx.fillStyle = 'white';
      ctx.fillText(name, cursor.x + 13, cursor.y + 12);
    }
  }
}
```

Awareness has its own outdated-timeout (default 30s); peers who go quiet vanish from `getStates()` automatically. No explicit stale-eviction needed.

- [ ] **Step 3: Remove now-unused per-entry state**

`entry.share.cursors` and `entry.share.lastCursorSentAt` were the legacy state. `lastCursorSentAt` is still needed for throttling. `cursors` is now derived from awareness and can be removed. In `startSharing`, update the `entry.share = {...}` block:

```js
  entry.share = {
    lastCursorSentAt: 0,
    rafId: null,
    hooks: hooks || {},
  };
```

- [ ] **Step 4: Two-tab Paint test including late join**

Open Paint in two tabs. Share/join. Move the mouse in tab A over the canvas. Expected: the colored cursor + name label appears at the matching position in tab B. Move the mouse out of the canvas in tab A — the cursor in tab B persists for up to 30s (awareness outdated-timeout), then disappears. Reload tab B and rejoin — the cursor vanishes immediately (its awareness state was cleared on reload).

Late-join test: in tab A, draw ~50 strokes. Close tab B and reopen, rejoin the same slug. Expected: tab B paints all 50 strokes during the sync handshake.

- [ ] **Step 5: Commit**

```bash
git add js/apps/paint/share.js
git commit -m "$(cat <<'EOF'
refactor(paint): migrate cursors to Yjs awareness

Cursor pulses now ride awareness.setLocalState; the rAF render loop
reads from awareness.getStates(). The bespoke makeAction('cursor') is
gone, along with the manual stale-eviction logic — awareness's own
outdated-timeout handles missing peers.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>
EOF
)"
```

---

## Task 13: Paint manual verification

**Files:** none

Run the full Paint multiplayer test list from the spec.

- [ ] **Step 1: Verify the 7 scenarios from the spec's Testing section, Paint variant**

Open two tabs:

1. Tab A opens Paint, clicks Share, picks slug `paint-test`. Member info shows "1".
2. Tab B opens Paint, opens Share dialog, types `paint-test`, clicks Share. Within ~1s, member info shows "2" in both.
3. Draw a few strokes in tab A; verify they appear in tab B within ~100ms.
4. Draw in tab B; verify tab A.
5. Move mouse in tab A over the canvas; verify the colored cursor + name appears in tab B.
6. Disconnect network in tab A (tray icon → Disconnect). Verify both tabs' share sessions end (member badge clears, no further sync).
7. **Late join**: In tab A draw 50 strokes. In tab B, click Stop Sharing then re-Share to the same slug. Verify all 50 strokes appear in tab B.

- [ ] **Step 2: Fix regressions**

If any of Paint's existing behavior broke (Paint local-only drawing, save to PNG, undo/redo, etc.), fix in place. Common pitfalls: forgetting to wrap `yArr.push` in `transact(... , 'local')` causes the observer to apply our own strokes twice.

- [ ] **Step 3: Commit any fixes**

```bash
git add ...
git commit -m "fix(paint): <one-line>"
```

---

## Self-Review Summary

After completing all 13 tasks, the implementation matches the spec's coverage:

- **Vendor Yjs:** Task 1.
- **`js/collab/y-session.js`:** Tasks 2–5 (skeleton, sync, awareness, presence).
- **Text app — `js/apps/text/share.js` + UI:** Tasks 7–9 (menu items, share module, cursor overlay).
- **Text verification:** Task 10.
- **Paint migration:** Tasks 11–12 (strokes, cursors).
- **Paint verification:** Task 13.
- **Shared color helper:** Task 6.

Non-goals from the spec (persistent CRDT in VFS, Doc/Sheet/Notes/Slide adoption, /Network browse auto-session, ACLs, history compaction) are correctly absent.

Things to watch during execution that the plan can't fully prescribe:

- **The `extraMenuItems` extension point in `js/document-window.js`** (Task 7) — confirm the existing patterns before designing; if a similar hook already exists under a different name, use that instead of adding a new field.
- **Trystero binary handling.** This plan assumes `sendSync({ kind, sv | update })` correctly transports the embedded Uint8Array fields. If Trystero base64-encodes only top-level Uint8Arrays and not nested ones, you'll need to send the bytes as the top-level argument and the `kind` as the metadata field of `makeAction`. Confirm with a Task 3 smoke test before depending on it.
- **CSS layout regressions** from wrapping the textarea in `.text-area-wrap` (Task 9). The wrap div must flex the same way the bare textarea did. If the textarea visibly shrinks or loses its border/background, fix in place.
- **Paint's `yArr.observe` delta walk** (Task 11) — Y.Array delta ops include `insert` and `retain` and `delete`; nothing else. The plan walks all three; if the actual delta event for Y.Array (not Y.Text) uses a different shape, fall back to `event.changes.added` (which yields `{insert: [items]}` items directly).
