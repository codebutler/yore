// Net-web lobby. Joins the `yore-netweb` Trystero room, broadcasts our
// presence (hostname + pubkey + site name) on join + heartbeat, and
// maintains the server roster Surf renders in its sidebar.
//
// Independent from net-fs / Buzz — same Trystero singleton, separate
// room. We join the room even when not serving (so we can discover and
// browse other people's servers); the presence payload carries a
// `serving` flag so peers only list machines that actually have a site,
// and drop us promptly when we toggle serving off.
//
// These announcements are not signed. One is believed when the same page's signed
// announcement in the file-sharing lobby has the same key (a page has one peer id
// in every room). Then the computer goes by its name there. Until then its site
// is listed with no name, and nothing is sent to it from here.
//
// Exposes the request/response action handles so host.js and client.js
// can use them without re-entering Trystero.

import { promiseFrom } from "../../../std/promise.ts";
import { noteActivity } from "../../yorenet.ts";
import { getTrystero, SELF } from "../../yorenet/internal/fabric.ts";
import { installPresenceProtocol } from "../../presence/internal/protocol.ts";
import { getWebIdentity, getServingEnabledSync } from "../config.ts";
import { emit as busEmit, on as busOn } from "../../bus.ts";
import {
  findByPeerId,
  TOPIC_ROSTER_CHANGED as TOPIC_NEIGHBORS_CHANGED,
} from "../../neighbors/internal/lobby.ts";
import { listProxyBindings } from "../../vnet/internal/proxy/registry.ts";
import {
  ROOM,
  APP_ID,
  ACT_HELLO,
  ACT_REQ,
  ACT_RESP,
  HEARTBEAT_MS,
  STALE_MS,
  PROTOCOL_VERSION,
  sanitizeAdvertisedPorts,
  type AdvertisedPort,
  type HelloPayload,
  type WebReqPayload,
  type WebRespPayload,
} from "../protocol.ts";

// Bus topic for roster changes. Subscribers re-query getServers().
export const TOPIC_ROSTER_CHANGED = "yore.netweb.roster-changed";
// Fired (by bootstrap) once the room is joined + request/response handlers
// are wired, so a pending page load can retry the moment we're reachable.
export const TOPIC_READY = "yore.netweb.ready";

// A send target: a specific peer id, the loopback SELF sentinel (see
// network/index.js), or omitted for a room-wide broadcast.
export type PeerTarget = string | typeof SELF | undefined;

type SendFn<T> = (payload: T, target?: PeerTarget) => unknown;
// The network layer's SELF loopback delivers with peerId === SELF (see
// network/index.js's wrappedSend); a real peer delivers its string peerId.
type RecvFn<T> = (handler: (payload: T, peerId: string | typeof SELF) => unknown) => void;

interface NetWebRoom {
  makeAction<T>(name: string): [SendFn<T>, RecvFn<T>];
  onPeerJoin(fn: (peerId: string) => void): void;
  onPeerLeave(fn: (peerId: string) => void): void;
  leave(): void;
}

export interface NetWebActions {
  sendReq: SendFn<WebReqPayload>;
  recvReq: RecvFn<WebReqPayload>;
  sendResp: SendFn<WebRespPayload>;
  recvResp: RecvFn<WebRespPayload>;
}

interface Heard {
  peerId: string;
  pubkey: string;
  ports: AdvertisedPort[];
  ts: number;
}

function ownAdvertisedPorts(): AdvertisedPort[] {
  return sanitizeAdvertisedPorts(
    listProxyBindings().map((b) => ({
      port: b.port,
      protocol: b.protocol,
      ...(b.dnsZone ? { zone: b.dnsZone } : {}),
    })),
  );
}

function samePorts(a: readonly AdvertisedPort[], b: readonly AdvertisedPort[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (!x || !y || x.port !== y.port || x.protocol !== y.protocol || x.zone !== y.zone) {
      return false;
    }
  }
  return true;
}

let room: NetWebRoom | null = null;
let actions: NetWebActions | null = null;
let staleSweepTimer: ReturnType<typeof setInterval> | null = null;
let presence: ReturnType<typeof installPresenceProtocol> | null = null;

let offNeighbors: (() => void) | null = null;
// peerId → what it last announced
const roster = new Map<string, Heard>();

/** The name of the computer a site says it is on, or null while only it says so. */
function provenName({ peerId, pubkey }: Heard): string | null {
  const neighbor = findByPeerId(peerId);
  return neighbor?.pubkey === pubkey ? neighbor.hostname : null;
}

function notify() {
  busEmit(TOPIC_ROSTER_CHANGED);
}

/** The sites here now; `hostname` is empty while a site is not proven. */
export function getRoster(): (Heard & { hostname: string })[] {
  return [...roster.values()].map((rec) => ({ ...rec, hostname: provenName(rec) ?? "" }));
}

export function findPeerByPubkey(pubkey: string): string | null {
  let newest: Heard | null = null;
  for (const rec of roster.values())
    if (rec.pubkey === pubkey && (!newest || rec.ts >= newest.ts) && provenName(rec) !== null)
      newest = rec;
  return newest?.peerId ?? null;
}

export function getActions(): NetWebActions | null {
  return actions;
}

export function isStarted() {
  return room !== null;
}

export function start() {
  return promiseFrom(() => {
    if (room) return;
    const trystero = getTrystero();
    room = trystero.joinRoom({ appId: APP_ID }, ROOM) as unknown as NetWebRoom;

    const [sendReq, recvReq] = room.makeAction<WebReqPayload>(ACT_REQ);
    const [sendResp, recvResp] = room.makeAction<WebRespPayload>(ACT_RESP);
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
      build: async (): Promise<HelloPayload> => {
        const id = await getWebIdentity();
        const ports = ownAdvertisedPorts();
        return {
          v: PROTOCOL_VERSION,
          hostname: id.hostname,
          pubkey: id.pubkey,
          serving: getServingEnabledSync(),
          ts: Date.now(),
          ...(ports.length > 0 ? { ports } : {}),
        };
      },
      recv: (payload: HelloPayload, peerId: string) => {
        noteActivity("rx");
        handleHello(payload, peerId);
      },
    });

    room.onPeerLeave((peerId: string) => {
      const rec = roster.get(peerId);
      roster.delete(peerId);
      if (rec) notify();
    });

    offNeighbors = busOn(TOPIC_NEIGHBORS_CHANGED, () => {
      if (roster.size) notify();
    });

    staleSweepTimer = setInterval(sweepStale, STALE_MS / 2);
  });
}

// Force an immediate re-announce — used when the user changes site name /
// docroot / the serving toggle so peers see it without waiting for the
// next heartbeat. The presence protocol re-runs build() each time.
export function broadcastHello() {
  return promiseFrom(() => presence?.announce());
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
  offNeighbors?.();
  offNeighbors = null;
  if (room) {
    try {
      room.leave();
    } catch {}
  }
  room = null;
  actions = null;
  roster.clear();
  notify();
}

function isRosterHello(value: unknown): value is {
  v: number;
  pubkey: string;
  serving?: unknown;
  ports?: unknown;
} {
  return (
    typeof value === "object" &&
    value !== null &&
    "v" in value &&
    value.v === PROTOCOL_VERSION &&
    "pubkey" in value &&
    typeof value.pubkey === "string" &&
    /^[0-9a-f]{64}$/.test(value.pubkey)
  );
}

function handleHello(payload: unknown, peerId: string) {
  if (!isRosterHello(payload)) return;

  // Stopped (or never) serving → ensure they're not listed.
  if (payload.serving === false) {
    if (roster.delete(peerId)) notify();
    return;
  }

  const prev = roster.get(peerId);
  const ports = sanitizeAdvertisedPorts(payload.ports);
  const rec: Heard = {
    peerId,
    pubkey: payload.pubkey,
    ports,
    ts: Date.now(),
  };
  roster.set(peerId, rec);
  if (!prev || prev.pubkey !== rec.pubkey || !samePorts(prev.ports, rec.ports)) {
    notify();
  }
}

function sweepStale() {
  const now = Date.now();
  let changed = false;
  for (const [peerId, rec] of roster.entries()) {
    if (now - rec.ts > STALE_MS) {
      roster.delete(peerId);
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
