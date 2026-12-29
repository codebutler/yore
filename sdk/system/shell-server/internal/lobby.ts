// Shell-server P2P lobby — join `yore-shell`, announce serving presence, keep
// a roster of peers offering a shell. On it is only who has proven the key it
// announces on the connection it is here over (peer-proof.ts).

import { promiseFrom } from "../../../std/promise.ts";
import { noteActivity } from "../../yorenet.ts";
import { getTrystero, SELF } from "../../yorenet/internal/fabric.ts";
import {
  installPeerProof,
  type PeerProof,
  type Standing,
} from "../../yorenet/internal/peer-proof.ts";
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
let hosting = false;
let proof: PeerProof | null = null;
let actions: ShellActions | null = null;
let staleSweepTimer: ReturnType<typeof setInterval> | null = null;
let presence: ReturnType<typeof installPresenceProtocol> | null = null;

/** What signed hellos said, by peer id. What is asked of it goes through proven(). */
const heard = new Map<string, RosterRec>();
const seenHellos = new Map<string, number>();
const warnedSkew = new Set<string>();
let lobbyGeneration = 0;

function notify() {
  busEmit(TOPIC_ROSTER_CHANGED);
}

/** Those whose key is proven on the connection there is now. */
export function getRoster(): RosterRec[] {
  const keys = proof?.keys();
  return keys ? [...heard.values()].filter((rec) => keys.get(rec.peerId) === rec.pubkey) : [];
}

/** Who announces a shell under a key it has not proven, for a message only. */
export function getUnproven(): (RosterRec & { standing: "old" | "failed" })[] {
  const known = new Set(getRoster().map((rec) => rec.pubkey));
  return [...heard.values()].flatMap((rec) => {
    const standing: Standing = proof?.standing(rec.peerId) ?? "waiting";
    if (standing === "waiting" || known.has(rec.pubkey)) return [];
    return [{ ...rec, standing: standing === "old" ? "old" : "failed" }];
  });
}

/** The proven computer of a key; of several, the one heard last. */
export function findPeerByPubkey(pubkey: string): string | null {
  let found: RosterRec | null = null;
  for (const rec of getRoster())
    if (rec.pubkey === pubkey && (!found || rec.ts >= found.ts)) found = rec;
  return found?.peerId ?? null;
}

/** Whether the computer at the other end of `peerId` is proven to be `pubkey`'s
 *  on the connection there is now. */
export function isProven(peerId: string, pubkey: string): boolean {
  return proof?.keyOf(peerId) === pubkey;
}

/** The key `peerId` proves, or what is to be said of one that proves none. */
export async function provenKey(
  peerId: string,
): Promise<{ key: string } | { why: "old" | "failed" }> {
  const key = await proof?.whenProven(peerId);
  return key ? { key } : { why: proof?.verdict(peerId) ?? "failed" };
}

export function getActions(): ShellActions | null {
  return actions;
}

/** Whether this process gives others a shell; peers are told. A program that
 *  only opens theirs announces none, whatever the switch says. */
export function setHosting(on: boolean) {
  hosting = on;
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

  proof = installPeerProof(room, {
    app: APP_ID,
    room: ROOM,
    key: async () => (await loadOrCreate()).nostrPubkey,
  });

  // One recv handler per action (Trystero keeps only the last); demux fans out.
  const { hangUpUnproven, wireP2pRecv } = await import("./p2p-wire.ts");
  wireP2pRecv(actions, isProven);
  proof.onChange((peerId) => {
    hangUpUnproven(peerId);
    if (heard.has(peerId)) notify();
  });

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
        serving: hosting && getServingEnabledSync(),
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
    if (heard.delete(peerId)) notify();
  });

  staleSweepTimer = setInterval(sweepStale, STALE_MS / 2);
}

export function broadcastHello() {
  return promiseFrom(() => presence?.announce());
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
      room.leave();
    } catch {
      /* */
    }
  }
  room = null;
  lobbyGeneration++;
  actions = null;
  heard.clear();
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

  proof?.ask(peerId, payload.pubkey);
  if (!payload.serving) {
    const rec = heard.get(peerId);
    if (rec) {
      heard.delete(peerId);
      dbg("roster −", rec.hostname, "stopped serving");
      notify();
    }
    return;
  }

  const prev = heard.get(peerId);
  const rec = { peerId, hostname: payload.hostname, pubkey: payload.pubkey, ts: Date.now() };
  heard.set(peerId, rec);
  if (!prev || prev.hostname !== rec.hostname || prev.pubkey !== rec.pubkey) {
    dbg("roster +", rec.hostname, rec.pubkey.slice(0, 8), `(${String(heard.size)} serving)`);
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
  for (const [peerId, rec] of heard.entries()) {
    if (now - rec.ts > STALE_MS) {
      heard.delete(peerId);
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
