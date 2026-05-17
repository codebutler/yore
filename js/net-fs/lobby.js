// Net-fs lobby. Joins the `cb-netfs` Trystero room, broadcasts our
// `hello` (hostname + pubkey) on join + heartbeat + peer-join, and
// maintains the host roster.
//
// Independent from Buddies — same Trystero singleton, separate room.
//
// Exposes the {sendReq, recvReq, sendResp, recvResp} action handles so
// host.js and client.js can use them without re-entering Trystero.

import { getTrystero, noteActivity } from '../network/index.js';
import { getIdentity } from './identity.js';
import {
  ROOM, APP_ID,
  ACT_HELLO, ACT_REQ, ACT_RESP,
  HEARTBEAT_MS, STALE_MS,
  PROTOCOL_VERSION,
} from './protocol.js';

let room = null;
let actions = null;
let heartbeatTimer = null;
let staleSweepTimer = null;
let sendHelloFn = null;
let identity = null;

// peerId → { hostname, pubkey, peerId, ts }
const roster = new Map();
// pubkey → peerId (most-recent connection wins on multi-tab)
const byPubkey = new Map();
const listeners = new Set();

function notify() {
  for (const fn of listeners) {
    try { fn(); } catch (e) { console.error('[net-fs] listener:', e); }
  }
}

export function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getRoster() {
  return [...roster.values()];
}

export function findPeerByPubkey(pubkey) {
  return byPubkey.get(pubkey) || null;
}

export function getActions() {
  return actions;
}

export function isStarted() {
  return room !== null;
}

export async function start() {
  if (room) return;
  identity = await getIdentity();
  const trystero = getTrystero();
  room = trystero.joinRoom({ appId: APP_ID }, ROOM);

  const [sendHello, recvHello] = room.makeAction(ACT_HELLO);
  const [sendReq,   recvReq]   = room.makeAction(ACT_REQ);
  const [sendResp,  recvResp]  = room.makeAction(ACT_RESP);
  sendHelloFn = sendHello;

  actions = {
    sendReq:  wrapSend(sendReq),
    recvReq,
    sendResp: wrapSend(sendResp),
    recvResp,
  };

  recvHello((payload, peerId) => {
    noteActivity('rx');
    handleHello(payload, peerId);
  });

  room.onPeerJoin((peerId) => {
    // New peer in the room — say hi so they get our hostname even if
    // they joined after our last heartbeat.
    broadcastHello();
  });

  room.onPeerLeave((peerId) => {
    const rec = roster.get(peerId);
    roster.delete(peerId);
    if (rec && byPubkey.get(rec.pubkey) === peerId) byPubkey.delete(rec.pubkey);
    notify();
  });

  // Initial hello + periodic heartbeat. Heartbeat keeps long-lived
  // sessions visible even if their PeerJoin event arrives before the
  // other side has finished initial actions setup.
  broadcastHello();
  heartbeatTimer = setInterval(broadcastHello, HEARTBEAT_MS);
  // Sweep stale roster entries (no hello in STALE_MS) — guards against
  // peers that disappear without a clean leave.
  staleSweepTimer = setInterval(sweepStale, STALE_MS / 2);
}

// Module-scoped so external callers (e.g. the Sharing settings window
// after a hostname change) can trigger an immediate re-announce without
// waiting for the next heartbeat. No-op when offline.
export function broadcastHello() {
  if (!room || !sendHelloFn || !identity) return;
  const payload = {
    v: PROTOCOL_VERSION,
    hostname: identity.hostname,
    pubkey: identity.pubkey,
    ts: Date.now(),
  };
  try { sendHelloFn(payload); }
  catch (e) { console.warn('[net-fs] hello broadcast failed:', e); }
  noteActivity('tx');
}

export function stop() {
  if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
  if (staleSweepTimer) { clearInterval(staleSweepTimer); staleSweepTimer = null; }
  if (room) { try { room.leave(); } catch {} }
  room = null;
  actions = null;
  sendHelloFn = null;
  identity = null;
  roster.clear();
  byPubkey.clear();
  notify();
}

function handleHello(payload, peerId) {
  if (!payload || typeof payload !== 'object') return;
  if (payload.v !== PROTOCOL_VERSION) return;
  if (typeof payload.hostname !== 'string' || typeof payload.pubkey !== 'string') return;
  // Ignore our own broadcast if it loops back somehow (Trystero shouldn't,
  // but cheap to guard).
  // (peerId is opaque; identifying self requires comparing pubkey.)
  const prev = roster.get(peerId);
  const rec = {
    peerId,
    hostname: payload.hostname,
    pubkey: payload.pubkey,
    ts: Date.now(),
  };
  roster.set(peerId, rec);
  byPubkey.set(payload.pubkey, peerId);
  if (!prev || prev.hostname !== rec.hostname || prev.pubkey !== rec.pubkey) notify();
}

function sweepStale() {
  const now = Date.now();
  let changed = false;
  for (const [peerId, rec] of [...roster.entries()]) {
    if (now - rec.ts > STALE_MS) {
      roster.delete(peerId);
      if (byPubkey.get(rec.pubkey) === peerId) byPubkey.delete(rec.pubkey);
      changed = true;
    }
  }
  if (changed) notify();
}

function wrapSend(fn) {
  return function tracedSend(payload, target) {
    noteActivity('tx');
    return fn(payload, target);
  };
}
