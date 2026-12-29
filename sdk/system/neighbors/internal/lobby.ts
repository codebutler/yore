// Net-fs lobby. Joins the `yore-netfs` Trystero room, broadcasts our
// a signed `hello` (hostname + pubkey bound to the transport peer id) on join
// + heartbeat + peer-join, and
// maintains the host roster. On the roster is only who has also proven that key
// on the connection it is here over (peer-proof.ts); getUnproven has the others.
//
// Independent from Buzz — same Trystero singleton, separate room.
//
// Exposes the {sendReq, recvReq, sendResp, recvResp} action handles so
// host.js and client.js can use them without re-entering Trystero.

import { noteActivity } from "../../yorenet.ts";
import { getTrystero, SELF } from "../../yorenet/internal/fabric.ts";
import type { InstrumentedRoom as Room } from "../../yorenet/internal/fabric.ts";
import {
  installPeerProof,
  type PeerProof,
  type Standing,
} from "../../yorenet/internal/peer-proof.ts";
import { installPresenceProtocol } from "../../presence/internal/protocol.ts";
import { getIdentity, type NetFsIdentity } from "../identity.ts";
import { signHello, verifyHello } from "./hello.ts";
import { chooseComputers } from "./one-of-a-key.ts";
import { ComputerNames, unprovenName } from "./peer-names.ts";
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
  /** The name it is shown under. */
  hostname: string;
  pubkey: string;
  ts: number;
}

/** What a signed hello said, whoever passed it on. */
interface Heard extends RosterEntry {
  announced: string;
}

export interface UnprovenEntry {
  hostname: string;
  pubkey: string;
  standing: Exclude<Standing, "waiting" | "proven">;
}

let room: Room | null = null;
let actions: LobbyActions | null = null;
let staleSweepTimer: ReturnType<typeof setInterval> | null = null;
let presence: ReturnType<typeof installPresenceProtocol> | null = null; // installPresenceProtocol's handle ({ announce, stop })
let proof: PeerProof | null = null;
let _identity: NetFsIdentity | null = null;

// Kept over stop(): a name stays its first holder's.
const names = new ComputerNames();
// By peer id. What is asked of it goes through proven().
const heard = new Map<string, Heard>();
/** Which computer a key's was the last time (`getRoster`). */
const chosenPeers = new Map<string, string>();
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

/** Those whose key is proven on the connection there is now. */
function proven(): Heard[] {
  const keys = proof?.keys();
  return keys ? [...heard.values()].filter((rec) => keys.get(rec.peerId) === rec.pubkey) : [];
}

/** The computer of each key. A key may be on several at once: a person who
 *  brought their profile to another computer, or a page that was opened again
 *  before the old one was gone. All that is asked of a key (its files, its
 *  address) goes to one of them, and goes on to it: were it the one heard last,
 *  each heartbeat would turn a neighbor's open folder into another computer's. */
export function getRoster(): RosterEntry[] {
  const chosen = chooseComputers(proven(), chosenPeers);
  chosenPeers.clear();
  for (const rec of chosen) chosenPeers.set(rec.pubkey, rec.peerId);
  return chosen;
}

/** The key that the other end of `peerId`'s connection has proven to hold, or
 *  null. A hello says a key, and that is less. */
export function provenKey(peerId: string): string | null {
  return proof?.keyOf(peerId) ?? null;
}

/** How many requests may wait for a proof at once, of one peer and of all; the
 *  next ones go on as if from somebody unknown. */
const SETTLING_OF_ONE = 4;
const SETTLING = 32;
/** Well before whoever asked gives up (REQ_TIMEOUT_MS): nothing is done after
 *  they were told that it failed. */
const SETTLE_MS = 5_000;
const settling = new Map<string, number>();

/** Waits for a proof that is on its way. A computer may know this one a moment
 *  before it is known here, and its first request then comes too early. One
 *  that never speaks of proofs is not waited for. False: whoever asked is gone,
 *  and `peerId` may be another connection's by now. */
export async function whenSettled(peerId: string): Promise<boolean> {
  const asked = proof;
  if (!asked) return false;
  if (asked.standing(peerId) !== "waiting" || asked.verdict(peerId) === "old") return true;
  const mine = settling.get(peerId) ?? 0;
  let all = 0;
  for (const count of settling.values()) all += count;
  if (mine >= SETTLING_OF_ONE || all >= SETTLING) return true;
  const link = asked.linkOf(peerId);
  if (link === null) return false;
  settling.set(peerId, mine + 1);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      asked.whenProven(peerId),
      new Promise((resolve) => (timer = setTimeout(resolve, SETTLE_MS))),
    ]);
  } finally {
    clearTimeout(timer);
    const left = (settling.get(peerId) ?? 1) - 1;
    if (left > 0) settling.set(peerId, left);
    else settling.delete(peerId);
  }
  return proof === asked && asked.linkOf(peerId) === link;
}

/** Who announced a key here and has not proven it, for a list only: nothing is
 *  sent to them, and the key and the name are only what they say. */
export function getUnproven(): UnprovenEntry[] {
  const known = new Set(proven().map((rec) => rec.pubkey));
  const out = new Map<string, UnprovenEntry>();
  for (const { peerId, announced, pubkey } of heard.values()) {
    if (known.has(pubkey) || out.has(pubkey)) continue;
    const standing = proof?.standing(peerId) ?? "waiting";
    if (standing === "waiting") continue;
    out.set(pubkey, {
      hostname: unprovenName(announced, pubkey),
      pubkey,
      standing: standing === "old" ? "old" : "failed",
    });
  }
  return [...out.values()];
}

/** Who `peerId` is on this lobby's connection. Another room has connections of
 *  its own, where somebody else may have the peer id: it takes the name from
 *  here only when the peer has announced the very key there, and gives a right
 *  only for a proof on its own connection. */
export function findByPeerId(peerId: string): RosterEntry | null {
  const rec = heard.get(peerId);
  return rec && proof?.keyOf(peerId) === rec.pubkey ? rec : null;
}

/** The peer id of a key's computer (`getRoster`). */
export function findPeerByPubkey(pubkey: string): string | null {
  return getRoster().find((rec) => rec.pubkey === pubkey)?.peerId ?? null;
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

  proof = installPeerProof(joined, {
    app: APP_ID,
    room: ROOM,
    key: async () => (await getIdentity()).pubkey,
  });
  proof.onChange((peerId) => {
    const rec = heard.get(peerId);
    if (!rec) return;
    giveName(rec);
    notify();
  });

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
    heard.delete(peerId);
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
  proof?.stop();
  proof = null;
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
  heard.clear();
  chosenPeers.clear();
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
  const prev = heard.get(peerId);
  const rec: Heard = {
    peerId,
    announced: p.hostname,
    hostname: prev?.hostname ?? "",
    pubkey: p.pubkey,
    ts: Date.now(),
  };
  heard.set(peerId, rec);
  giveName(rec);
  // Its Yore may have started to answer, or its key may be another one now.
  proof?.ask(peerId, p.pubkey);
  if (!prev || prev.hostname !== rec.hostname || prev.pubkey !== rec.pubkey) notify();
}

/** Only a proven computer takes a name. */
function giveName(rec: Heard): void {
  rec.hostname =
    proof?.keyOf(rec.peerId) === rec.pubkey
      ? names.label(rec.announced, rec.pubkey, { peerId: rec.peerId, own: _identity?.hostname })
      : unprovenName(rec.announced, rec.pubkey);
}

function sweepStale() {
  const now = Date.now();
  let changed = false;
  for (const [peerId, rec] of Array.from(heard.entries())) {
    if (now - rec.ts > STALE_MS) {
      heard.delete(peerId);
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
