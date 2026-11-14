// Shell-server P2P lobby — join `yore-shell`, announce serving presence, keep
// a roster of peers offering a shell. Mirrors net-web/lobby.ts.

import { promiseFrom } from "../../../std/promise.ts";
import { noteActivity } from "../../yorenet.ts";
import { getTrystero, SELF } from "../../yorenet/internal/fabric.ts";
import { installPresenceProtocol } from "../../presence/internal/protocol.ts";
import { emit as busEmit } from "../../bus.ts";
import { loadOrCreate } from "../../identity/internal/keys.ts";
import { signSystem } from "../../identity/internal/system-signature.ts";
import { getIdentity as getNetFsIdentity } from "../../neighbors/identity.ts";
import { getServingEnabledSync } from "../config.ts";
import { dbg, describeKey } from "./debug.ts";
import { verifyHello } from "./auth.ts";
import {
  ROOM,
  APP_ID,
  ACT_HELLO,
  ACT_OFFER,
  ACT_DECIDE,
  ACT_DATA,
  ACT_RESIZE,
  ACT_HANGUP,
  HEARTBEAT_MS,
  STALE_MS,
  PROTOCOL_VERSION,
  HELLO_TAG,
  helloFields,
  type HelloPayload,
  type OfferPayload,
  type DecidePayload,
  type DataMeta,
  type ResizePayload,
  type HangupPayload,
} from "./protocol.ts";

export const TOPIC_ROSTER_CHANGED = "yore.shellServer.roster";

export type PeerTarget = string | typeof SELF | undefined;

// A JSON action: the payload is stringified on the wire, so T must be
// JSON-round-trippable — NO typed arrays (see DataMeta in protocol.ts).
type SendFn<T> = (payload: T, target?: PeerTarget) => unknown;
type RecvFn<T> = (handler: (payload: T, peerId: string | typeof SELF) => void) => void;

// A BINARY action: raw bytes travel top-level (the only form Trystero keeps
// binary), with a small JSON envelope in the third `metadata` argument.
type SendBinFn<M> = (payload: Uint8Array, target?: PeerTarget, meta?: M) => unknown;
type RecvBinFn<M> = (
  handler: (payload: Uint8Array, peerId: string | typeof SELF, meta: M | undefined) => void,
) => void;

interface ShellRoom {
  makeAction<T>(name: string): [SendFn<T>, RecvFn<T>];
  onPeerJoin(fn: (peerId: string) => void): void;
  onPeerLeave(fn: (peerId: string) => void): void;
  getPeers(): Record<string, unknown>;
  leave(): void;
}

export interface ShellActions {
  sendOffer: SendFn<OfferPayload>;
  recvOffer: RecvFn<OfferPayload>;
  sendDecide: SendFn<DecidePayload>;
  recvDecide: RecvFn<DecidePayload>;
  sendData: SendBinFn<DataMeta>;
  recvData: RecvBinFn<DataMeta>;
  sendResize: SendFn<ResizePayload>;
  recvResize: RecvFn<ResizePayload>;
  sendHangup: SendFn<HangupPayload>;
  recvHangup: RecvFn<HangupPayload>;
}

export interface RosterRec {
  peerId: string;
  hostname: string;
  pubkey: string;
  ts: number;
}

let room: ShellRoom | null = null;
let actions: ShellActions | null = null;
let staleSweepTimer: ReturnType<typeof setInterval> | null = null;
let presence: ReturnType<typeof installPresenceProtocol> | null = null;

const roster = new Map<string, RosterRec>();
const byPubkey = new Map<string, string>();
const seenHellos = new Map<string, number>();
const warnedSkew = new Set<string>();
let lobbyGeneration = 0;

function notify() {
  busEmit(TOPIC_ROSTER_CHANGED);
}

export function getRoster(): RosterRec[] {
  return Array.from(roster.values());
}

export function findPeerByPubkey(pubkey: string): string | null {
  return byPubkey.get(pubkey) || null;
}

export function getActions(): ShellActions | null {
  return actions;
}

export function isStarted() {
  return room !== null;
}

export async function start() {
  if (room) return;
  const trystero = getTrystero();
  room = trystero.joinRoom({ appId: APP_ID }, ROOM) as unknown as ShellRoom;
  lobbyGeneration++;

  const [sendOffer, recvOffer] = room.makeAction<OfferPayload>(ACT_OFFER);
  const [sendDecide, recvDecide] = room.makeAction<DecidePayload>(ACT_DECIDE);
  // Bytes action: same underlying makeAction, but the pair is used with the
  // binary calling convention (payload = raw bytes, envelope = metadata).
  const [sendData, recvData] = room.makeAction<Uint8Array>(ACT_DATA) as unknown as [
    SendBinFn<DataMeta>,
    RecvBinFn<DataMeta>,
  ];
  const [sendResize, recvResize] = room.makeAction<ResizePayload>(ACT_RESIZE);
  const [sendHangup, recvHangup] = room.makeAction<HangupPayload>(ACT_HANGUP);
  actions = {
    sendOffer: wrapSend(sendOffer),
    recvOffer,
    sendDecide: wrapSend(sendDecide),
    recvDecide,
    sendData: wrapSendBin(sendData),
    recvData,
    sendResize: wrapSend(sendResize),
    recvResize,
    sendHangup: wrapSend(sendHangup),
    recvHangup,
  };

  // One recv handler per action (Trystero keeps only the last); demux fans out.
  const { wireP2pRecv } = await import("./p2p-wire.ts");
  wireP2pRecv(actions);

  presence = installPresenceProtocol(room, {
    action: ACT_HELLO,
    heartbeatMs: HEARTBEAT_MS,
    build: async (): Promise<HelloPayload> => {
      const sys = await loadOrCreate();
      let hostname = "pc";
      try {
        hostname = (await getNetFsIdentity()).hostname || hostname;
      } catch {
        /* */
      }
      const hello = {
        v: PROTOCOL_VERSION,
        hostname,
        pubkey: sys.nostrPubkey,
        serving: getServingEnabledSync(),
        ts: Date.now(),
      };
      const sig = await signSystem(sys.nostrPubkey, HELLO_TAG, helloFields(hello, trystero.selfId));
      return { ...hello, sig };
    },
    recv: (payload: HelloPayload, peerId: string) => {
      noteActivity("rx");
      void handleHello(payload, peerId);
    },
  });

  room.onPeerLeave((peerId: string) => {
    seenHellos.delete(peerId);
    warnedSkew.delete(peerId);
    const rec = roster.get(peerId);
    roster.delete(peerId);
    if (rec && byPubkey.get(rec.pubkey) === peerId) byPubkey.delete(rec.pubkey);
    if (rec) notify();
  });

  staleSweepTimer = setInterval(sweepStale, STALE_MS / 2);
}

export function broadcastHello() {
  return promiseFrom(() => {
    presence?.announce();
  });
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
    } catch {
      /* */
    }
  }
  room = null;
  lobbyGeneration++;
  actions = null;
  roster.clear();
  byPubkey.clear();
  seenHellos.clear();
  warnedSkew.clear();
  notify();
}

async function handleHello(payload: HelloPayload, peerId: string) {
  const generation = lobbyGeneration;
  const stillConnected = () =>
    generation === lobbyGeneration &&
    Object.prototype.hasOwnProperty.call(room?.getPeers() ?? {}, peerId);
  if (!(await verifyHello(payload, peerId, seenHellos, Date.now(), warnedSkew, stillConnected)))
    return;

  dbg(
    "hello",
    peerId,
    payload.hostname,
    describeKey(payload.pubkey),
    payload.serving ? "serving" : "not serving",
  );

  if (payload.serving === false) {
    const rec = roster.get(peerId);
    if (rec) {
      roster.delete(peerId);
      if (byPubkey.get(rec.pubkey) === peerId) byPubkey.delete(rec.pubkey);
      dbg("roster −", rec.hostname, "stopped serving");
      notify();
    }
    return;
  }

  const prev = roster.get(peerId);
  const rec = { peerId, hostname: payload.hostname, pubkey: payload.pubkey, ts: Date.now() };
  roster.set(peerId, rec);
  byPubkey.set(payload.pubkey, peerId);
  if (!prev || prev.hostname !== rec.hostname || prev.pubkey !== rec.pubkey) {
    dbg("roster +", rec.hostname, rec.pubkey.slice(0, 8), `(${String(roster.size)} serving)`);
    notify();
  }
}

function sweepStale() {
  const now = Date.now();
  const peers = room?.getPeers() ?? {};
  for (const peerId of seenHellos.keys()) {
    if (!Object.prototype.hasOwnProperty.call(peers, peerId)) seenHellos.delete(peerId);
  }
  for (const peerId of warnedSkew) {
    if (!Object.prototype.hasOwnProperty.call(peers, peerId)) warnedSkew.delete(peerId);
  }
  let changed = false;
  for (const [peerId, rec] of roster.entries()) {
    if (now - rec.ts > STALE_MS) {
      roster.delete(peerId);
      if (byPubkey.get(rec.pubkey) === peerId) byPubkey.delete(rec.pubkey);
      dbg(
        "roster −",
        rec.hostname,
        `stale (${String(Math.round((now - rec.ts) / 1000))}s since hello)`,
      );
      changed = true;
    }
  }
  if (changed) notify();
}

function wrapSend<T>(fn: SendFn<T>): SendFn<T> {
  return function tracedSend(payload: T, target?: PeerTarget) {
    noteActivity("tx");
    return fn(payload, target);
  };
}

// The binary counterpart — it MUST forward the third argument. Reusing
// wrapSend here would typecheck through a cast and silently drop the metadata
// envelope, leaving every data frame without its sid.
function wrapSendBin<M>(fn: SendBinFn<M>): SendBinFn<M> {
  return function tracedSendBin(payload: Uint8Array, target?: PeerTarget, meta?: M) {
    noteActivity("tx");
    return fn(payload, target, meta);
  };
}
