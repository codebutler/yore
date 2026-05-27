// Net-web lobby. Joins the `cb-netweb` Trystero room, broadcasts our
// presence (hostname + pubkey + site name) on join + heartbeat, and
// maintains the server roster Surf renders in its sidebar.
//
// Independent from net-fs / Buddies — same Trystero singleton, separate
// room. We join the room even when not serving (so we can discover and
// browse other people's servers); the presence payload carries a
// `serving` flag so peers only list machines that actually have a site,
// and drop us promptly when we toggle serving off.
//
// Exposes the request/response action handles so host.js and client.js
// can use them without re-entering Trystero.

import { getTrystero, noteActivity } from "../network/index.js";
import { installPresenceProtocol } from "../network/presence.js";
import { getWebIdentity, getServingEnabledSync } from "./config.js";
import { emit as busEmit } from "../bus.js";
import {
  ROOM,
  APP_ID,
  ACT_HELLO,
  ACT_REQ,
  ACT_RESP,
  HEARTBEAT_MS,
  STALE_MS,
  PROTOCOL_VERSION,
} from "./protocol.js";

// Bus topic for roster changes. Subscribers re-query getServers().
export const TOPIC_ROSTER_CHANGED = "cb.netweb.roster-changed";
// Fired (by bootstrap) once the room is joined + request/response handlers
// are wired, so a pending page load can retry the moment we're reachable.
export const TOPIC_READY = "cb.netweb.ready";

let room = null;
let actions = null;
let staleSweepTimer = null;
let presence = null;

// peerId → { peerId, hostname, pubkey, ts }
const roster = new Map();
// pubkey → peerId (most-recent connection wins on multi-tab)
const byPubkey = new Map();

function notify() {
  busEmit(TOPIC_ROSTER_CHANGED);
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
  const trystero = getTrystero();
  room = trystero.joinRoom({ appId: APP_ID }, ROOM);

  const [sendReq, recvReq] = room.makeAction(ACT_REQ);
  const [sendResp, recvResp] = room.makeAction(ACT_RESP);
  actions = {
    sendReq: wrapSend(sendReq),
    recvReq,
    sendResp: wrapSend(sendResp),
    recvResp,
  };

  presence = installPresenceProtocol(room, {
    action: ACT_HELLO,
    heartbeatMs: HEARTBEAT_MS,
    // Announce who we are (hostname + pubkey) and whether we're serving.
    // A `serving: false` hello drops us from peers' lists promptly.
    build: async () => {
      const id = await getWebIdentity();
      return {
        v: PROTOCOL_VERSION,
        hostname: id.hostname,
        pubkey: id.pubkey,
        serving: getServingEnabledSync(),
        ts: Date.now(),
      };
    },
    recv: (payload, peerId) => {
      noteActivity("rx");
      handleHello(payload, peerId);
    },
  });

  room.onPeerLeave((peerId) => {
    const rec = roster.get(peerId);
    roster.delete(peerId);
    if (rec && byPubkey.get(rec.pubkey) === peerId) byPubkey.delete(rec.pubkey);
    if (rec) notify();
  });

  staleSweepTimer = setInterval(sweepStale, STALE_MS / 2);
}

// Force an immediate re-announce — used when the user changes site name /
// docroot / the serving toggle so peers see it without waiting for the
// next heartbeat. The presence protocol re-runs build() each time.
export async function broadcastHello() {
  presence?.announce();
}

export function stop() {
  if (presence) {
    presence.stop();
    presence = null;
  }
  if (staleSweepTimer) {
    clearInterval(staleSweepTimer);
    staleSweepTimer = null;
  }
  if (room) {
    try {
      room.leave();
    } catch {}
  }
  room = null;
  actions = null;
  roster.clear();
  byPubkey.clear();
  notify();
}

function handleHello(payload, peerId) {
  if (!payload || typeof payload !== "object") return;
  if (payload.v !== PROTOCOL_VERSION) return;
  if (typeof payload.hostname !== "string" || typeof payload.pubkey !== "string") return;

  // Stopped (or never) serving → ensure they're not listed.
  if (payload.serving === false) {
    const rec = roster.get(peerId);
    if (rec) {
      roster.delete(peerId);
      if (byPubkey.get(rec.pubkey) === peerId) byPubkey.delete(rec.pubkey);
      notify();
    }
    return;
  }

  const prev = roster.get(peerId);
  const rec = { peerId, hostname: payload.hostname, pubkey: payload.pubkey, ts: Date.now() };
  roster.set(peerId, rec);
  byPubkey.set(payload.pubkey, peerId);
  if (!prev || prev.hostname !== rec.hostname || prev.pubkey !== rec.pubkey) notify();
}

function sweepStale() {
  const now = Date.now();
  let changed = false;
  for (const [peerId, rec] of roster.entries()) {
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
    noteActivity("tx");
    return fn(payload, target);
  };
}
