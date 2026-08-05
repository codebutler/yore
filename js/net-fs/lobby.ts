// Net-fs lobby. Joins the `yore-netfs` Trystero room, broadcasts our
// `hello` (hostname + pubkey) on join + heartbeat + peer-join, and
// maintains the host roster.
//
// Independent from Buzz — same Trystero singleton, separate room.
//
// Exposes the {sendReq, recvReq, sendResp, recvResp} action handles so
// host.js and client.js can use them without re-entering Trystero.

import { getTrystero, noteActivity, SELF } from "../network/index.ts";
import type { Room } from "../../vendor/trystero/trystero.mjs";
import { installPresenceProtocol } from "../network/presence.ts";
import { getIdentity } from "./identity.ts";
import { emit as busEmit } from "../bus.ts";
import {
  ROOM,
  APP_ID,
  ACT_HELLO,
  ACT_REQ,
  ACT_RESP,
  ACT_GC,
  HEARTBEAT_MS,
  STALE_MS,
  PROTOCOL_VERSION,
} from "./protocol.ts";
import { lanPrefixCache } from "../vnet/proxy/prefix-cache.ts";
import { toLanPrefix, IDENTITY_NET_FS } from "../vnet/yore6-addr.ts";

// Bus topic for roster changes. Subscribers re-query getRoster().
export const TOPIC_ROSTER_CHANGED = "yore.netfs.roster-changed";

// A send target: a specific peer id, the loopback SELF sentinel (see
// network/index.js), or omitted for a room-wide broadcast.
export type PeerTarget = string | typeof SELF | undefined;

// Action handles shared with host.js / client.js. Declared method-style so
// the (narrower-typed) real Trystero senders/receivers assign cleanly.
// recv* peerId is string | SELF because loopback delivery uses the sentinel.
export interface LobbyActions {
  sendReq(payload: unknown, target?: PeerTarget): unknown;
  recvReq<T = unknown>(fn: (payload: T, peerId: string | typeof SELF) => void): void;
  sendResp(payload: unknown, target?: PeerTarget): unknown;
  recvResp<T = unknown>(fn: (payload: T, peerId: string | typeof SELF) => void): void;
  /** guest-connect sub-protocol (plan L7/L8) — see protocol.ts's ACT_GC. */
  sendGc(payload: unknown, target?: PeerTarget): unknown;
  recvGc<T = unknown>(fn: (payload: T, peerId: string | typeof SELF) => void): void;
}

interface RosterEntry {
  peerId: string;
  hostname: string;
  pubkey: string;
  ts: number;
}

let room: Room | null = null;
let actions: LobbyActions | null = null;
let staleSweepTimer: ReturnType<typeof setInterval> | null = null;
let presence: ReturnType<typeof installPresenceProtocol> | null = null; // installPresenceProtocol's handle ({ announce, stop })
let _identity: import("./identity.ts").NetFsIdentity | null = null;

// peerId → { hostname, pubkey, peerId, ts }
const roster = new Map<string, RosterEntry>();
// pubkey → peerId (most-recent connection wins on multi-tab)
const byPubkey = new Map<string, string>();

function notify() {
  busEmit(TOPIC_ROSTER_CHANGED);
}

export function getRoster() {
  return [...roster.values()];
}

export function findPeerByPubkey(pubkey: string) {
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
  const id = await getIdentity();
  _identity = id;
  const trystero = getTrystero();
  const joined = trystero.joinRoom({ appId: APP_ID }, ROOM);
  room = joined;

  const [sendReq, recvReq] = joined.makeAction(ACT_REQ);
  const [sendResp, recvResp] = joined.makeAction(ACT_RESP);
  const [sendGc, recvGc] = joined.makeAction(ACT_GC);
  // Cast: Trystero's TargetPeers is string-only; our wrapped senders also
  // accept SELF (handled by the network layer's makeAction proxy).
  actions = {
    sendReq: wrapSend(sendReq) as LobbyActions["sendReq"],
    recvReq: recvReq as unknown as LobbyActions["recvReq"],
    sendResp: wrapSend(sendResp) as LobbyActions["sendResp"],
    recvResp: recvResp as unknown as LobbyActions["recvResp"],
    sendGc: wrapSend(sendGc) as LobbyActions["sendGc"],
    recvGc: recvGc as unknown as LobbyActions["recvGc"],
  };

  // Hello broadcast + heartbeat + on-join retries are all handled by
  // the shared presence protocol. We just supply the payload builder
  // and the recv handler.
  presence = installPresenceProtocol(joined, {
    action: ACT_HELLO,
    heartbeatMs: HEARTBEAT_MS,
    build: () => ({
      v: PROTOCOL_VERSION,
      hostname: id.hostname,
      pubkey: id.pubkey,
      ts: Date.now(),
    }),
    recv: (payload, peerId) => {
      noteActivity("rx");
      handleHello(payload, peerId);
    },
  });

  joined.onPeerLeave((peerId) => {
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
  _identity = await getIdentity(); // refresh in case hostname changed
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
  _identity = null;
  roster.clear();
  byPubkey.clear();
  notify();
}

function handleHello(payload: unknown, peerId: string) {
  if (!payload || typeof payload !== "object") return;
  const p = payload as { v?: unknown; hostname?: unknown; pubkey?: unknown };
  if (p.v !== PROTOCOL_VERSION) return;
  if (typeof p.hostname !== "string" || typeof p.pubkey !== "string") return;
  // Ignore our own broadcast if it loops back somehow (Trystero shouldn't,
  // but cheap to guard). Self is surfaced in /Neighbors via identity, not
  // the remote roster — see netFS.list + listingPeers().
  if (_identity && p.pubkey === _identity.pubkey) return;
  const prev = roster.get(peerId);
  const rec = {
    peerId,
    hostname: p.hostname,
    pubkey: p.pubkey,
    ts: Date.now(),
  };
  roster.set(peerId, rec);
  byPubkey.set(p.pubkey, peerId);
  // Seed the keyed-LAN `prefix → fullkey` cache (plan L7): a hello carries a
  // verified-enough full key for routing, and re-seeds each heartbeat so the
  // TTL tracks liveness. Malformed keys are skipped.
  try {
    lanPrefixCache.seed(toLanPrefix(IDENTITY_NET_FS, p.pubkey).bytes, p.pubkey);
  } catch {
    /* not a 32-hex net-fs key */
  }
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

function wrapSend<A extends unknown[]>(fn: (...args: A) => unknown) {
  return function tracedSend(...args: A) {
    noteActivity("tx");
    return fn(...args);
  };
}
