// Wire protocol for P2P remote shells. Trystero room `yore-shell`; action
// names fit the 12-byte limit. Byte streaming rides `shData` with a
// session id; negotiation is offer/decide. Not SSH — SSH is vnet :22.

import { bytesToHex } from "../../../std/hex.ts";

export const ROOM = "yore-shell";
export const APP_ID = "yore-shell";

export const ACT_HELLO = "hello";
export const ACT_OFFER = "offer";
export const ACT_DECIDE = "decide";
export const ACT_DATA = "shData";
export const ACT_RESIZE = "shResize";
export const ACT_HANGUP = "shHangup";

export const PROTOCOL_VERSION = 4;
export const OFFER_TAG = "yore-shell-offer-v4";
export const HELLO_TAG = "yore-shell-hello-v4";
export const DECIDE_TAG = "yore-shell-decide-v4";
export const HEARTBEAT_MS = 15_000;
export const STALE_MS = 45_000;
export const HELLO_MAX_AGE_MS = 60_000;

/** A session id has 128 bits of randomness, even though traffic also checks its peer. */
export function newSessionId(): string {
  return `p2p-${bytesToHex(crypto.getRandomValues(new Uint8Array(16)))}`;
}

/** Refuse malformed or oversized requests before signing a reply. */
export function validRequestId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 64;
}

/** How large a terminal the other computer asks for may be, in cells. */
const MAX_CELLS = 1000;

/** A terminal's size as the other computer says it, or null for what is none. */
export function terminalSize(cols: number, rows: number): { cols: number; rows: number } | null {
  if (!(cols >= 1 && rows >= 1)) return null;
  const cells = (value: number) => Math.min(Math.floor(value), MAX_CELLS);
  return { cols: cells(cols), rows: cells(rows) };
}

export interface HelloPayload {
  v: number;
  hostname: string;
  pubkey: string;
  serving: boolean;
  ts: number;
  sig: string;
}

/** A broadcast hello is signed for its actual transport sender. */
export function helloFields(
  hello: Omit<HelloPayload, "sig">,
  from: string,
): [number, string, string, boolean, number, string] {
  return [hello.v, hello.hostname, hello.pubkey, hello.serving, hello.ts, from];
}

export interface OfferPayload {
  v: number;
  reqId: string;
  /** Caller's system (Nostr) pubkey — shown in the consent dialog, and what
   *  the host's trust and block lists are keyed on. */
  pubkey: string;
  screenName?: string | null;
  cols: number;
  rows: number;
  /** The caller's BIP-340 system signature (hex), proving the
   *  pubkey is theirs and binding the offer to this caller and this host. */
  sig: string;
}

/** What an offer's signature covers: the request, who it claims to be, and
 *  both transport peer ids, so an offer cannot be replayed from another peer
 *  or to another host. A loopback offer names this peer at both ends. */
export function offerFields(
  offer: Omit<OfferPayload, "sig" | "cols" | "rows">,
  from: string,
  to: string,
): [string, string, string, string, string] {
  return [offer.reqId, offer.pubkey, offer.screenName ?? "", from, to];
}

export interface DecidePayload {
  v: number;
  reqId: string;
  ok: boolean;
  /** Assigned by host on accept; client tags data/resize/hangup with this. */
  sid?: string;
  error?: string;
  sig: string;
}

/** The host's answer binds the request, assigned session and both peers. */
export function decideFields(
  decide: Omit<DecidePayload, "sig">,
  from: string,
  to: string,
): [number, string, boolean, string, string, string, string] {
  return [decide.v, decide.reqId, decide.ok, decide.sid ?? "", decide.error ?? "", from, to];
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
