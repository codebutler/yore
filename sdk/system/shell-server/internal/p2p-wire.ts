// Single demux for shell-server Trystero actions. Trystero's wrapped recv
// keeps only one handler per action name — host + client must share it.

import { getTrystero, SELF } from "../../yorenet/internal/fabric.ts";
import { dbg } from "./debug.ts";
import type { ShellActions } from "./lobby.ts";
import {
  PROTOCOL_VERSION,
  terminalSize,
  type OfferPayload,
  type DecidePayload,
  type ResizePayload,
  type HangupPayload,
} from "./protocol.ts";

type OfferHandler = (payload: OfferPayload, peerId: string | typeof SELF) => void;
type DecideHandler = (payload: DecidePayload, peerId: string | typeof SELF) => void;

const offerHandlers = new Set<OfferHandler>();
const decideHandlers = new Set<DecideHandler>();

/** sid → host-side push/resize/hangup */
export const hostLive = new Map<
  string,
  {
    peerId: string;
    /** Whose computer it is: proven, and to stay so. */
    pubkey: string;
    push(b: Uint8Array): void;
    /** The caller is gone, or no longer proven: nothing is sent to it. */
    hangup(): void;
    /** Ends it from here, and tells the caller. */
    end(): void;
    resize(cols: number, rows: number): void;
  }
>();

/** Whose offer the user is asked about now: one for each computer and key. */
export const hostAsking = new Set<{
  readonly peerId: string;
  readonly pubkey: string;
  withdraw(): void;
}>();

/** sid → client-side push/hangup */
export const clientLive = new Map<
  string,
  {
    peerId: string;
    pubkey: string;
    push(b: Uint8Array): void;
    /** `why` is shown in the terminal. */
    hangup(why?: string): void;
  }
>();

const ENDED = "The connection to that computer has ended.";

type IsProven = (peerId: string, pubkey: string) => boolean;

/** The room's actions that are wired; a new room has new ones. */
let wired: ShellActions | null = null;
let isProven: IsProven = () => false;

function isResizePayload(value: unknown): value is ResizePayload {
  return (
    typeof value === "object" &&
    value !== null &&
    "v" in value &&
    typeof value.v === "number" &&
    "sid" in value &&
    typeof value.sid === "string" &&
    "cols" in value &&
    typeof value.cols === "number" &&
    "rows" in value &&
    typeof value.rows === "number"
  );
}

function isHangupPayload(value: unknown): value is HangupPayload {
  return (
    typeof value === "object" &&
    value !== null &&
    "v" in value &&
    typeof value.v === "number" &&
    "sid" in value &&
    typeof value.sid === "string"
  );
}

function fromBoundPeer(
  bound: { peerId: string; pubkey: string },
  sender: string | typeof SELF,
  kind: string,
): boolean {
  if (sender === SELF) return getTrystero().selfId === bound.peerId;
  if (sender === bound.peerId && isProven(sender, bound.pubkey)) return true;
  dbg("frame reject", kind, "not the session's computer", sender);
  return false;
}

/** Ends the sessions of `peerId` with a computer it is not proven to be any more,
 *  whether it has proven another key since or none. */
export function hangUpUnproven(peerId: string): void {
  const over = (row: { peerId: string; pubkey: string }) =>
    row.peerId === peerId && !isProven(peerId, row.pubkey);
  for (const row of hostLive.values()) if (over(row)) row.hangup();
  for (const row of hostAsking) if (over(row)) row.withdraw();
  for (const row of clientLive.values()) if (over(row)) row.hangup(ENDED);
}

export function onOffer(handler: OfferHandler): () => void {
  offerHandlers.add(handler);
  return () => offerHandlers.delete(handler);
}

export function onDecide(handler: DecideHandler): () => void {
  decideHandlers.add(handler);
  return () => decideHandlers.delete(handler);
}

export function wireP2pRecv(actions: ShellActions, proven: IsProven) {
  if (wired === actions) return;
  wired = actions;
  isProven = proven;

  actions.recvOffer((payload, peerId) => {
    for (const h of offerHandlers) {
      try {
        h(payload, peerId);
      } catch (e) {
        console.warn("[shell-server] offer handler:", e);
      }
    }
  });

  actions.recvDecide((payload, peerId) => {
    for (const h of decideHandlers) {
      try {
        h(payload, peerId);
      } catch (e) {
        console.warn("[shell-server] decide handler:", e);
      }
    }
  });

  // Bytes arrive top-level; the {v, sid} envelope rides Trystero's metadata.
  actions.recvData((bytes, peerId, meta) => {
    if (!meta || meta.v !== PROTOCOL_VERSION || !meta.sid) return;
    // Trystero hands binary payloads back as Uint8Array; a non-typed-array
    // here means the sender put the bytes somewhere JSON.stringify could
    // reach them (see DataMeta in protocol.ts). Say so instead of dropping
    // silently — that silence cost a "connects but renders nothing" session.
    if (!(bytes instanceof Uint8Array)) {
      dbg("data frame dropped — payload is not binary:", typeof bytes, bytes);
      return;
    }
    const host = hostLive.get(meta.sid);
    if (host && fromBoundPeer(host, peerId, "data")) host.push(bytes);
    const client = clientLive.get(meta.sid);
    if (client && fromBoundPeer(client, peerId, "data")) client.push(bytes);
  });

  actions.recvResize((payload: unknown, peerId) => {
    if (!isResizePayload(payload) || payload.v !== PROTOCOL_VERSION || !payload.sid) return;
    const size = terminalSize(payload.cols, payload.rows);
    const host = hostLive.get(payload.sid);
    if (size && host && fromBoundPeer(host, peerId, "resize")) host.resize(size.cols, size.rows);
  });

  actions.recvHangup((payload: unknown, peerId) => {
    if (!isHangupPayload(payload) || payload.v !== PROTOCOL_VERSION || !payload.sid) return;
    const host = hostLive.get(payload.sid);
    if (host && fromBoundPeer(host, peerId, "hangup")) host.hangup();
    const client = clientLive.get(payload.sid);
    if (client && fromBoundPeer(client, peerId, "hangup")) client.hangup(ENDED);
  });
}

export function resetP2pWireForTests() {
  offerHandlers.clear();
  decideHandlers.clear();
  hostLive.clear();
  hostAsking.clear();
  clientLive.clear();
  wired = null;
  isProven = () => false;
}
