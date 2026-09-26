// Wire protocol for P2P remote shells. Trystero room `yore-shell`; action
// names fit the 12-byte limit. Byte streaming rides `shData` with a
// session id; negotiation is offer/decide. Not SSH — SSH is vnet :22.

export const ROOM = "yore-shell";
export const APP_ID = "yore-shell";

export const ACT_HELLO = "hello";
export const ACT_OFFER = "offer";
export const ACT_DECIDE = "decide";
export const ACT_DATA = "shData";
export const ACT_RESIZE = "shResize";
export const ACT_HANGUP = "shHangup";

export const PROTOCOL_VERSION = 1;
export const HEARTBEAT_MS = 15_000;
export const STALE_MS = 45_000;

export interface HelloPayload {
  v: number;
  hostname: string;
  pubkey: string;
  serving: boolean;
  ts: number;
}

export interface OfferPayload {
  v: number;
  reqId: string;
  /** Caller's system (Nostr) pubkey — shown in the consent dialog. */
  pubkey: string;
  screenName?: string | null;
  cols: number;
  rows: number;
}

export interface DecidePayload {
  v: number;
  reqId: string;
  ok: boolean;
  /** Assigned by host on accept; client tags data/resize/hangup with this. */
  sid?: string;
  error?: string;
}

/**
 * Terminal bytes ride the wire as a TOP-LEVEL binary payload with this
 * envelope in Trystero's `metadata` argument — NOT as `{v, sid, b: Uint8Array}`.
 *
 * Trystero only treats a message as binary when the payload ITSELF is a
 * TypedArray/ArrayBuffer/Blob; anything else goes through `JSON.stringify`
 * (vendor/trystero: `toJson = JSON.stringify`). A Uint8Array nested in an
 * object therefore arrives as `{"0":12,"1":34,…}`, and p2p-wire's
 * `instanceof Uint8Array` guard dropped every frame — a session that
 * negotiated fine and then rendered nothing. Loopback (`SELF`) hid it, since
 * that path structuredClones and preserves the type.
 */
export interface DataMeta {
  v: number;
  sid: string;
}

export interface ResizePayload {
  v: number;
  sid: string;
  cols: number;
  rows: number;
}

export interface HangupPayload {
  v: number;
  sid: string;
}
