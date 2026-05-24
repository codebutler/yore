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

import { Y, syncProtocol, awarenessProtocol, encoding, decoding } from '../../vendor/yjs/yjs.mjs';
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
  // Canonical y-protocols/sync envelope on a single channel. Each
  // payload is a Uint8Array whose first byte is the y-protocols message
  // type (step1 = state vector, step2 = response diff, update = post-
  // handshake update). syncProtocol.writeSyncStep1/2/Update + lib0/
  // encoding produce the bytes; syncProtocol.readSyncMessage consumes
  // them. Same envelope every y-websocket / y-webrtc connector uses.
  const [sendSync, recvSync] = room.makeAction('y-sync');

  /** @type {Set<string>} */
  const syncStep1SentTo = new Set();

  function sendSyncStep1To(peerId) {
    if (stopped) return;
    try {
      const enc = encoding.createEncoder();
      syncProtocol.writeSyncStep1(enc, ydoc);
      sendSync(encoding.toUint8Array(enc), peerId);
      syncStep1SentTo.add(peerId);
    } catch (e) {
      console.warn('[y-session] writeSyncStep1 failed:', e);
    }
  }

  recvSync((bytes, peerId) => {
    if (stopped || !(bytes instanceof Uint8Array)) return;
    try {
      const decoder = decoding.createDecoder(bytes);
      const replyEnc = encoding.createEncoder();
      // readSyncMessage dispatches by message type:
      //   step1 → writes step2 into replyEnc
      //   step2 / update → applies to ydoc (with the 'remote' origin we
      //                    pass below), writes nothing
      // We also want to send our own step1 on first contact so peers
      // can reply with what we don't have.
      const messageType = syncProtocol.readSyncMessage(decoder, replyEnc, ydoc, 'remote');
      if (encoding.length(replyEnc) > 0) {
        sendSync(encoding.toUint8Array(replyEnc), peerId);
      }
      if (!syncStep1SentTo.has(peerId)) sendSyncStep1To(peerId);
      void messageType; // suppress unused-var lint if any
    } catch (e) {
      console.warn('[y-session] readSyncMessage failed:', e);
    }
  });

  // Broadcast every local update. origin === 'remote' updates came in
  // via readSyncMessage above; don't echo them back.
  onYUpdate = (update, origin) => {
    if (stopped) return;
    if (origin === 'remote') return;
    try {
      const enc = encoding.createEncoder();
      syncProtocol.writeUpdate(enc, update);
      sendSync(encoding.toUint8Array(enc));
    } catch (e) {
      console.warn('[y-session] writeUpdate failed:', e);
    }
  };
  ydoc.on('update', onYUpdate);

  // On peer-join, kick the handshake.
  room.onPeerJoin((peerId) => {
    if (stopped) return;
    sendSyncStep1To(peerId);
  });

  // On peer-leave, clear the step1-sent tracking so a reconnecting
  // peer re-handshakes cleanly.
  room.onPeerLeave((peerId) => {
    syncStep1SentTo.delete(peerId);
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
