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
  // appId → room prefix. `cb-board` matches Paint's pre-Yjs room name
  // so users on the old build still meet users on this one. `cb-text`
  // is a fresh namespace (Text didn't share before).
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
  let onYUpdate = null;
  let onAwarenessChange = null;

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
    // Announce our departure FIRST — onAwarenessChange must still be
    // active to broadcast it. Then flip `stopped` and tear down.
    try { awarenessProtocol.removeAwarenessStates(awareness, [awareness.clientID], 'local'); } catch {}
    stopped = true;
    if (netUnsub) { netUnsub(); netUnsub = null; }
    if (presence) { presence.stop(); presence = null; }
    try { if (onAwarenessChange) awareness.off('update', onAwarenessChange); } catch {}
    try { if (onYUpdate) ydoc.off('update', onYUpdate); } catch {}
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

  // ── Sync ─────────────────────────────────────────────────────────────
  // Two channels because Trystero only treats Uint8Array as binary when
  // it's the top-level payload — nested under an object key it falls
  // through to JSON.stringify, which mangles typed-array bytes into
  // {"0":1,"1":2,…}. Splitting kind:'sv' and kind:'update' into
  // makeAction('y-sv') / makeAction('y-update') keeps the bytes intact.
  const [sendSv,     recvSv]     = room.makeAction('y-sv');
  const [sendUpdate, recvUpdate] = room.makeAction('y-update');

  // Track who we've already sent our state vector to so we don't
  // re-volley after every reply, and clear on peer-leave so a
  // reconnecting peer can negotiate fresh state.
  /** @type {Set<string>} */
  const svSentTo = new Set();

  function sendStateVectorTo(peerId) {
    if (stopped) return;
    try {
      sendSv(Y.encodeStateVector(ydoc), peerId);
      svSentTo.add(peerId);
    } catch (e) {
      console.warn('[y-session] sendStateVector failed:', e);
    }
  }

  recvSv((sv, peerId) => {
    if (stopped || !(sv instanceof Uint8Array)) return;
    // Reply with the diff they don't have.
    try {
      const diff = Y.encodeStateAsUpdate(ydoc, sv);
      sendUpdate(diff, peerId);
    } catch (e) {
      console.warn('[y-session] reply-with-diff failed:', e);
    }
    // First time we've heard from this peer? Send our SV too so they
    // can reply with what we don't have.
    if (!svSentTo.has(peerId)) sendStateVectorTo(peerId);
  });

  recvUpdate((update) => {
    if (stopped || !(update instanceof Uint8Array)) return;
    try {
      Y.applyUpdate(ydoc, update, 'remote');
    } catch (e) {
      console.warn('[y-session] applyUpdate failed:', e);
    }
  });

  // Broadcast every local update. origin === 'remote' updates came in
  // via recvUpdate above; don't echo them back.
  onYUpdate = (update, origin) => {
    if (stopped) return;
    if (origin === 'remote') return;
    try { sendUpdate(update); }
    catch (e) { console.warn('[y-session] broadcast update failed:', e); }
  };
  ydoc.on('update', onYUpdate);

  // On peer-join, kick the handshake.
  room.onPeerJoin((peerId) => {
    if (stopped) return;
    sendStateVectorTo(peerId);
  });

  // On peer-leave, clear the SV-sent tracking so a reconnecting peer
  // can re-establish state cleanly.
  room.onPeerLeave((peerId) => {
    svSentTo.delete(peerId);
  });

  // ── Awareness ───────────────────────────────────────────────────────
  // y-protocols/awareness produces a Uint8Array via encodeAwarenessUpdate.
  // Pass it as the TOP-LEVEL payload to sendAware (NOT wrapped in an
  // object) — same Trystero binary-only-at-top-level rule as the sync
  // channel above.
  const [sendAware, recvAware] = room.makeAction('y-aware');

  onAwarenessChange = (changes, origin) => {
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

  return { leave };
}
