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
