// Single demux for shell-server Trystero actions. Trystero's wrapped recv
// keeps only one handler per action name — host + client must share it.

import { SELF } from "../../yorenet/internal/fabric.ts";
import { dbg } from "./debug.ts";
import type { ShellActions } from "./lobby.ts";
import {
  PROTOCOL_VERSION,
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
    push(b: Uint8Array): void;
    hangup(): void;
    resize(cols: number, rows: number): void;
  }
>();

/** sid → client-side push/hangup */
export const clientLive = new Map<
  string,
  {
    push(b: Uint8Array): void;
    hangup(): void;
  }
>();

let wired = false;

export function onOffer(handler: OfferHandler): () => void {
  offerHandlers.add(handler);
  return () => offerHandlers.delete(handler);
}

export function onDecide(handler: DecideHandler): () => void {
  decideHandlers.add(handler);
  return () => decideHandlers.delete(handler);
}

export function wireP2pRecv(actions: ShellActions) {
  if (wired) return;
  wired = true;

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
  actions.recvData((bytes, _peerId, meta) => {
    if (!meta || meta.v !== PROTOCOL_VERSION || !meta.sid) return;
    // Trystero hands binary payloads back as Uint8Array; a non-typed-array
    // here means the sender put the bytes somewhere JSON.stringify could
    // reach them (see DataMeta in protocol.ts). Say so instead of dropping
    // silently — that silence cost a "connects but renders nothing" session.
    if (!(bytes instanceof Uint8Array)) {
      dbg("data frame dropped — payload is not binary:", typeof bytes, bytes);
      return;
    }
    hostLive.get(meta.sid)?.push(bytes);
    clientLive.get(meta.sid)?.push(bytes);
  });

  actions.recvResize((payload: ResizePayload) => {
    if (!payload || payload.v !== PROTOCOL_VERSION || !payload.sid) return;
    if (payload.cols > 0 && payload.rows > 0) {
      hostLive.get(payload.sid)?.resize(payload.cols, payload.rows);
    }
  });

  actions.recvHangup((payload: HangupPayload) => {
    if (!payload || payload.v !== PROTOCOL_VERSION || !payload.sid) return;
    hostLive.get(payload.sid)?.hangup();
    clientLive.get(payload.sid)?.hangup();
  });
}

export function resetP2pWireForTests() {
  offerHandlers.clear();
  decideHandlers.clear();
  hostLive.clear();
  clientLive.clear();
  wired = false;
}
