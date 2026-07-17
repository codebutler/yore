// Net-fs lobby. Joins the `cb-netfs` Trystero room, broadcasts our
// `hello` (hostname + pubkey) on join + heartbeat + peer-join, and
// maintains the host roster.
//
// Independent from Buzz — same Trystero singleton, separate room.
//
// Exposes the {sendReq, recvReq, sendResp, recvResp} action handles so
// host.js and client.js can use them without re-entering Trystero.

import { getTrystero, noteActivity } from "../network/index.ts";
import { installPresenceProtocol } from "../network/presence.ts";
import { getIdentity } from "./identity.ts";
import { emit as busEmit } from "../bus.ts";
import {
  ROOM,
  APP_ID,
  ACT_HELLO,
  ACT_REQ,
  ACT_RESP,
  HEARTBEAT_MS,
  STALE_MS,
  PROTOCOL_VERSION,
} from "./protocol.ts";

// Bus topic for roster changes. Subscribers re-query getRoster().
export const TOPIC_ROSTER_CHANGED = "cb.netfs.roster-changed";

let room: { makeAction: (arg0: string) => [any, any]; onPeerLeave: (arg0: (peerId: any) => void) => void; leave: () => void; } = null;
let actions: { sendReq: (payload: any, target: any) => any; recvReq: any; sendResp: (payload: any, target: any) => any; recvResp: any; } = null;
let staleSweepTimer: number = null;
let presence: { announce: any; stop: any; } = null; // installPresenceProtocol's handle ({ announce, stop })
let identity: unknown = null;

// peerId → { hostname, pubkey, peerId, ts }
const roster = new Map();
// pubkey → peerId (most-recent connection wins on multi-tab)
const byPubkey = new Map();

function notify() {
  busEmit(TOPIC_ROSTER_CHANGED);
}

export function getRoster() {
  return [...roster.values()];
}

export function findPeerByPubkey(pubkey: any) {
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

  const [sendReq, recvReq] = room.makeAction(ACT_REQ);
  const [sendResp, recvResp] = room.makeAction(ACT_RESP);
  actions = {
    sendReq: wrapSend(sendReq),
    recvReq,
    sendResp: wrapSend(sendResp),
    recvResp,
  };

  // Hello broadcast + heartbeat + on-join retries are all handled by
  // the shared presence protocol. We just supply the payload builder
  // and the recv handler.
  presence = installPresenceProtocol(room, {
    action: ACT_HELLO,
    heartbeatMs: HEARTBEAT_MS,
    build: () => ({
      v: PROTOCOL_VERSION,
      hostname: identity.hostname,
      pubkey: identity.pubkey,
      ts: Date.now(),
    }),
    recv: (payload: any, peerId: any) => {
      noteActivity("rx");
      handleHello(payload, peerId);
    },
  });

  room.onPeerLeave((peerId: any) => {
    const rec = roster.get(peerId);
    roster.delete(peerId);
    if (rec && byPubkey.get(rec.pubkey) === peerId) byPubkey.delete(rec.pubkey);
    notify();
  });

  // Sweep stale roster entries (no hello in STALE_MS) — guards against
  // peers that disappear without a clean leave.
  staleSweepTimer = setInterval(sweepStale, STALE_MS / 2);
}

// External callers (e.g. the Sharing settings window after a hostname
// change) trigger an immediate re-announce so peers see the new value
// without waiting for the next heartbeat. The presence protocol re-
// runs our build() callback each time, so this picks up whatever
// identity holds right now.
export async function broadcastHello() {
  identity = await getIdentity(); // refresh in case hostname changed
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
  identity = null;
  roster.clear();
  byPubkey.clear();
  notify();
}

function handleHello(payload: { v: number; hostname: any; pubkey: any; }, peerId: any) {
  if (!payload || typeof payload !== "object") return;
  if (payload.v !== PROTOCOL_VERSION) return;
  if (typeof payload.hostname !== "string" || typeof payload.pubkey !== "string") return;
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
  for (const [peerId, rec] of Array.from(roster.entries())) {
    if (now - rec.ts > STALE_MS) {
      roster.delete(peerId);
      if (byPubkey.get(rec.pubkey) === peerId) byPubkey.delete(rec.pubkey);
      changed = true;
    }
  }
  if (changed) notify();
}

function wrapSend(fn: (arg0: any, arg1: any) => any) {
  return function tracedSend(payload: any, target: any) {
    noteActivity("tx");
    return fn(payload, target);
  };
}
