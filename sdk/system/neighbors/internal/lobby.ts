// Net-fs lobby. Joins the `yore-netfs` Trystero room, broadcasts our
// a signed `hello` (hostname + pubkey bound to the transport peer id) on join
// + heartbeat + peer-join, and
// maintains the host roster.
//
// Independent from Buzz — same Trystero singleton, separate room.
//
// Exposes the {sendReq, recvReq, sendResp, recvResp} action handles so
// host.js and client.js can use them without re-entering Trystero.

import { noteActivity } from "../../yorenet.ts";
import { getTrystero, SELF } from "../../yorenet/internal/fabric.ts";
import type { InstrumentedRoom as Room } from "../../yorenet/internal/fabric.ts";
import { installPresenceProtocol } from "../../presence/internal/protocol.ts";
import { getIdentity, type NetFsIdentity } from "../identity.ts";
import { signHello, verifyHello } from "./hello.ts";
import { ComputerNames } from "./peer-names.ts";
import { emit as busEmit } from "../../bus.ts";
import {
  ROOM,
  APP_ID,
  ACT_HELLO,
  ACT_REQ,
  ACT_RESP,
  ACT_EVT,
  ACT_IP6,
  HEARTBEAT_MS,
  STALE_MS,
  PROTOCOL_VERSION,
  TOPIC_ROSTER_CHANGED,
} from "./protocol.ts";

export { TOPIC_ROSTER_CHANGED };

// A send target: a specific peer id, the loopback SELF sentinel (see
// network/index.js), or omitted for a room-wide broadcast.
export type PeerTarget = string | typeof SELF | undefined;

// Action handles shared with host.js / client.js. Declared method-style so
// the (narrower-typed) real Trystero senders/receivers assign cleanly.
// recv* peerId is string | SELF because loopback delivery uses the sentinel.
export interface LobbyActions {
  sendReq(payload: unknown, target?: PeerTarget): Promise<void>;
  recvReq(fn: (payload: unknown, peerId: string | typeof SELF) => unknown): void;
  sendResp(payload: unknown, target?: PeerTarget): Promise<void>;
  recvResp(fn: (payload: unknown, peerId: string | typeof SELF) => unknown): void;
  sendEvt(payload: unknown, target?: PeerTarget): Promise<void>;
  recvEvt(fn: (payload: unknown, peerId: string | typeof SELF) => unknown): void;
  /** Raw IPv6 overlay packets; payload is an ArrayBuffer/Uint8Array. */
  sendIp6(payload: Uint8Array | ArrayBuffer, target?: PeerTarget): Promise<void>;
  recvIp6(fn: (payload: unknown, peerId: string | typeof SELF) => unknown): void;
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
let _identity: NetFsIdentity | null = null;

// Kept over stop(): a name stays its first holder's.
const names = new ComputerNames();
// peerId → { hostname, pubkey, peerId, ts }
const roster = new Map<string, RosterEntry>();
// pubkey → peerId (most-recent connection wins on multi-tab)
const byPubkey = new Map<string, string>();
const peerLeaveListeners = new Set<(peerId: string) => void>();

export function onPeerLeave(fn: (peerId: string) => void) {
  peerLeaveListeners.add(fn);
  return () => peerLeaveListeners.delete(fn);
}
// Async signature checks that finish after a peer leaves must not resurrect it.
const peerEpochs = new Map<string, number>();
const seen = new Map<string, number>();
const warnedSkew = new Map<string, number>();

function notify() {
  busEmit(TOPIC_ROSTER_CHANGED);
}

export function getRoster() {
  return [...roster.values()];
}

/** Who the connection `peerId` is, by its signed announcement. A page has one
 *  peer id in every room it joins, so other rooms may ask too. */
export function findByPeerId(peerId: string) {
  return roster.get(peerId) ?? null;
}

/** The key that the other end of `peerId`'s connection has proven to hold. No
 *  connection here proves one yet: a hello says a key, and that is less. */
export function provenKey(_peerId: string): string | null {
  return null;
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
  const selfPeerId = trystero.selfId;
  const joined = trystero.joinRoom({ appId: APP_ID }, ROOM);
  room = joined;

  const [sendReq, recvReq] = joined.makeAction(ACT_REQ);
  const [sendResp, recvResp] = joined.makeAction(ACT_RESP);
  const [sendEvt, recvEvt] = joined.makeAction(ACT_EVT);
  const [sendIp6, recvIp6] = joined.makeAction(ACT_IP6);
  actions = {
    sendReq: wrapSend(sendReq),
    recvReq: recvReq,
    sendResp: wrapSend(sendResp),
    recvResp: recvResp,
    sendEvt: wrapSend(sendEvt),
    recvEvt: recvEvt,
    sendIp6: wrapSend(sendIp6),
    recvIp6: recvIp6,
  };

  // Hello broadcast + heartbeat + on-join retries are all handled by
  // the shared presence protocol. We just supply the payload builder
  // and the recv handler.
  presence = installPresenceProtocol(joined, {
    action: ACT_HELLO,
    heartbeatMs: HEARTBEAT_MS,
    build: () =>
      signHello({
        v: PROTOCOL_VERSION,
        hostname: id.hostname,
        pubkey: id.pubkey,
        peerId: selfPeerId,
        ts: Date.now(),
      }),
    recv: (payload, peerId) => {
      noteActivity("rx");
      const epoch = peerEpochs.get(peerId) ?? 0;
      void handleHello(payload, peerId, epoch);
    },
  });

  joined.onPeerLeave((peerId) => {
    for (const fn of peerLeaveListeners) fn(peerId);
    peerEpochs.set(peerId, (peerEpochs.get(peerId) ?? 0) + 1);
    const rec = roster.get(peerId);
    roster.delete(peerId);
    if (rec) refreshPubkeyOwner(rec.pubkey);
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
  return presence?.announce();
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
      // Fabric retains this exact completion in leavingRooms; stop stays synchronous.
      // oxlint-disable-next-line typescript/no-floating-promises
      room.leave();
    } catch {}
  }
  room = null;
  actions = null;
  _identity = null;
  roster.clear();
  byPubkey.clear();
  peerEpochs.clear();
  seen.clear();
  warnedSkew.clear();
  notify();
}

async function handleHello(payload: unknown, peerId: string, epoch: number) {
  const p = await verifyHello(payload, peerId, seen, Date.now(), warnedSkew);
  if (!p || (peerEpochs.get(peerId) ?? 0) !== epoch) return;
  // Ignore our own broadcast if it loops back somehow (Trystero shouldn't,
  // but cheap to guard). Self is surfaced in /Neighbors via identity, not
  // the remote roster — see netFS.list + listingPeers().
  if (_identity && p.pubkey === _identity.pubkey) return;
  const prev = roster.get(peerId);
  const rec = {
    peerId,
    hostname: names.label(p.hostname, p.pubkey, { peerId, own: _identity?.hostname }),
    pubkey: p.pubkey,
    ts: Date.now(),
  };
  roster.set(peerId, rec);
  if (prev?.pubkey && prev.pubkey !== p.pubkey) refreshPubkeyOwner(prev.pubkey);
  refreshPubkeyOwner(p.pubkey);
  if (!prev || prev.hostname !== rec.hostname || prev.pubkey !== rec.pubkey) notify();
}

function refreshPubkeyOwner(pubkey: string) {
  let newest: RosterEntry | null = null;
  for (const rec of roster.values()) {
    if (rec.pubkey === pubkey && (!newest || rec.ts >= newest.ts)) newest = rec;
  }
  if (newest) byPubkey.set(pubkey, newest.peerId);
  else byPubkey.delete(pubkey);
}

function sweepStale() {
  const now = Date.now();
  let changed = false;
  for (const [peerId, rec] of Array.from(roster.entries())) {
    if (now - rec.ts > STALE_MS) {
      roster.delete(peerId);
      refreshPubkeyOwner(rec.pubkey);
      changed = true;
    }
  }
  if (changed) notify();
}

function wrapSend<A extends unknown[], R>(fn: (...args: A) => R) {
  return function tracedSend(...args: A) {
    noteActivity("tx");
    return fn(...args);
  };
}
