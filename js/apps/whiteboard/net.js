// Trystero wiring for the Whiteboard app. One Trystero room per
// whiteboard slug (default `main`); within the room three actions:
//   - stroke    (broadcast)      every completed stroke
//   - presence  (broadcast)      who's in the room, for the member list
//   - bfReq     (broadcast)      "I just joined, anyone got history?"
//   - bfResp    (targeted)       reply with a stroke buffer
//
// We deliberately reuse the same `@trystero-p2p/torrent` strategy as the
// chat app; multiple Trystero rooms can coexist on the same trackers.
// Stroke envelopes are NOT signed (matches the "trust within a room"
// model we agreed on for v1) — they do carry `fromPubkey` + `fromName`
// for display only.

import { log, dbg, warn } from '../chat/debug.js';

const APP_ID = 'cb-board';
const ROOM_PREFIX = 'cb-board-';

let TrysteroPromise = null;
function getTrystero() {
  if (TrysteroPromise) return TrysteroPromise;
  const candidates = [
    'https://esm.sh/@trystero-p2p/torrent',
    'https://cdn.jsdelivr.net/npm/@trystero-p2p/torrent/+esm',
  ];
  TrysteroPromise = (async () => {
    let lastErr;
    for (const url of candidates) {
      try {
        const m = await import(/* @vite-ignore */ url);
        if (typeof m.joinRoom !== 'function') throw new Error('module loaded but no joinRoom');
        log('[Whiteboard] loaded trystero from', url);
        return m;
      } catch (e) {
        lastErr = e;
        warn('[Whiteboard] failed to load trystero from', url, e);
      }
    }
    throw lastErr || new Error('all-cdns-failed');
  })();
  return TrysteroPromise;
}

// Single active board at a time — the app's UI is built around one
// canvas. Switching boards means leaving the current room and joining
// the next.
let current = null; // { slug, room, actions, members, strokes, listeners }

export function getCurrent() { return current; }

export async function joinBoard(slug) {
  if (current && current.slug === slug) return current;
  if (current) await leaveBoard();

  const trystero = await getTrystero();
  const room = trystero.joinRoom({ appId: APP_ID }, ROOM_PREFIX + slug);
  log('[Whiteboard] joined room', slug);

  const [sendStroke,    recvStroke]    = room.makeAction('stroke');
  const [sendPresence,  recvPresence]  = room.makeAction('presence');
  const [sendCursor,    recvCursor]    = room.makeAction('cursor');
  const [sendBackfillReq,  recvBackfillReq]  = room.makeAction('bfReq');
  const [sendBackfillResp, recvBackfillResp] = room.makeAction('bfResp');

  current = {
    slug,
    room,
    actions: {
      sendStroke, recvStroke,
      sendPresence, recvPresence,
      sendCursor, recvCursor,
      sendBackfillReq, recvBackfillReq,
      sendBackfillResp, recvBackfillResp,
    },
    // peerId → { pubkey, screenName, ts }
    members: new Map(),
    // Rolling buffer of strokes seen (newest last), capped so the
    // backfill response stays a reasonable size.
    strokes: [],
    listeners: new Set(),
  };

  // Treat any peer join as a chance to re-announce so the joiner sees us
  // in their member list without waiting for our next heartbeat.
  room.onPeerJoin(() => emit('peer-join'));
  room.onPeerLeave((peerId) => {
    if (current && current.members.delete(peerId)) emit('members');
  });

  return current;
}

export async function leaveBoard() {
  if (!current) return;
  const c = current;
  current = null;
  try { c.room.leave(); } catch {}
}

// Trim the rolling stroke buffer. We cap fairly aggressively — even at
// 500 strokes a heavy whiteboard backfill stays a few hundred KB.
const STROKE_BUFFER_CAP = 500;
export function recordStroke(stroke) {
  if (!current) return;
  current.strokes.push(stroke);
  while (current.strokes.length > STROKE_BUFFER_CAP) current.strokes.shift();
}

// Subscribe to board events. Events:
//   stroke   — { stroke }
//   members  — (no payload) — call getMembers() to read
//   topic    — (reserved)
//   meta     — (reserved)
//   peer-join— a Trystero peer joined (signal to re-announce)
//   history-loaded — backfill arrived and was applied
export function onBoardEvent(fn) {
  if (!current) return () => {};
  current.listeners.add(fn);
  return () => current && current.listeners.delete(fn);
}

export function emit(event, data) {
  if (!current) return;
  for (const fn of current.listeners) {
    try { fn(event, data); } catch (e) { warn('[Whiteboard] listener:', e); }
  }
}

export function getMembers() {
  if (!current) return [];
  // De-dupe by pubkey (same user in multiple tabs → same pubkey, two peerIds).
  const byPubkey = new Map();
  for (const m of current.members.values()) byPubkey.set(m.pubkey, m);
  return [...byPubkey.values()];
}

export { APP_ID, ROOM_PREFIX, STROKE_BUFFER_CAP };
