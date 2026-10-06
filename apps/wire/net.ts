// YoreNet transport for Wire (sdk/net/rooms.ts). Owns the yore-wire room
// lifecycle, channel wiring, presence announce (hello), search broadcast + result
// correlation, RTT pings. Feature modules (library, transfer, lobby,
// wishlist) plug in via callbacks passed to start().

import { join, type Announcement, type Room } from "../../sdk/net/rooms.ts";
import { publicIdentity as loadIdentity, currentIdentity } from "../../sdk/system/identity.ts";
import type { JsonValue } from "../../sdk/std/json-value.ts";

import * as peerState from "./peer-state.ts";
import * as library from "./library.ts";
import type { Kind, SearchHit, ListEntry } from "./library.ts";
import {
  ROOM,
  APP_ID,
  PROTOCOL_VERSION,
  ACT_HELLO,
  ACT_SEARCH,
  ACT_HIT,
  ACT_XF_REQ,
  ACT_XF_CHK,
  ACT_XF_ERR,
  ACT_XF_Q,
  ACT_LS_REQ,
  ACT_LS_RESP,
  ACT_CHAT,
  ACT_PING,
  ACT_PONG,
  HEARTBEAT_MS,
  REQ_TIMEOUT_MS,
  newReqId,
} from "./protocol.ts";

// ── Wire protocol payload shapes ─────────────────────────────────────
// Mirrors the action names in ./protocol.ts. Senders live here (and in
// transfer.ts / library.ts, which construct these same literals);
// receivers are the WireHandlers callbacks below and this file's own
// handle* functions.

interface HelloPayload {
  v: number;
  pubkey: string;
  screenName: string;
  libCount: number;
  ts: number;
}

interface SearchQueryPayload {
  v: number;
  reqId: string;
  query: string;
  kind: string | null;
  fromPubkey?: string;
  ts: number;
}

interface HitPayload {
  v: number;
  reqId: string;
  fromPubkey?: string;
  screenName: string;
  files: SearchHit[];
}

interface LsReqPayload {
  v: number;
  reqId: string;
  path: string;
}

interface LsRespPayload {
  v: number;
  reqId: string;
  path: string;
  error?: string;
  entries?: ListEntry[];
}

// lsReq()'s resolved shape — browse-window.ts casts to this same shape
// at its call site (net.lsReq's Promise executor stores `resolve` in an
// untyped-at-the-Map-generic-level slot, same reasoning documented there).
export interface LsResult {
  ok: boolean;
  error?: string;
  entries?: ListEntry[];
  path?: string;
}

interface XfReqPayload {
  v: number;
  reqId: string;
  path: string;
  hash?: string;
  offset?: number;
  length?: number;
}

// Same wire shape as XfReqPayload, but with offset/hash/length required
// (as `T | undefined` rather than `?:`) — this is the type WireHandlers.
// onXfReq is declared with, so it structurally matches transfer.ts's own
// handleIncomingRequest(payload: { reqId; path; offset; length; hash })
// signature (whose keys are all unconditionally present, just untyped).
// XfReqPayload can't be used directly there: TS treats "optional key" and
// "required key of type T | undefined" as distinct for assignability, even
// though both read as `undefined` at runtime when the key is absent.
interface XfReqRecv {
  v: number;
  reqId: string;
  path: string;
  hash: string | undefined;
  offset: number | undefined;
  length: number | undefined;
}

// Framing for an xfChunk send — rides as the byte channel's `meta`
// alongside the chunk bytes (see the ACT_XF_CHK wiring below).
interface XfChunkMeta {
  v: number;
  reqId: string;
  seq: number;
  total: number;
  done: boolean;
}

interface XfErrPayload {
  v: number;
  reqId: string;
  error: string;
}

interface XfQueuedPayload {
  v: number;
  reqId: string;
  position: number;
}

interface ChatPayload {
  v: number;
  fromPubkey: string;
  screenName: string;
  body: string;
  ts: number;
}

interface PingPongPayload {
  v: number;
  reqId: string;
  ts: number;
}

let room: Room | null = null;
let presence: Announcement | null = null;
let started = false;

interface WireSenders {
  srch: (p: SearchQueryPayload) => void;
  hit: (p: HitPayload, peerId: string) => void;
  xfReq: (p: XfReqPayload, peerId: string) => void;
  xfChunk: (bytes: Uint8Array, meta: XfChunkMeta, peerId: string) => void;
  xfErr: (p: XfErrPayload, peerId: string) => void;
  xfQueued: (p: XfQueuedPayload, peerId: string) => void;
  lsReq: (p: LsReqPayload, peerId: string) => void;
  lsResp: (p: LsRespPayload, peerId: string) => void;
  chat: (p: ChatPayload) => void;
  ping: (p: PingPongPayload, peerId: string) => void;
  pong: (p: PingPongPayload, peerId: string) => void;
}

// Senders are populated by start(). Other modules import { send } and
// call send.xfChunk(...), send.hit(...), etc.
export const send: WireSenders = {} as WireSenders;

// Pending searches initiated by the local user. Each maps reqId →
// { onHit, timer }. Late hits (after timeout) are silently dropped.
const pendingSearches = new Map<
  string,
  { onHit: (payload: HitPayload, peerId: string) => void; timer: ReturnType<typeof setTimeout> }
>();
// Pending pings keyed by reqId.
const pendingPings = new Map<
  string,
  {
    resolve: (rtt: number | null) => void;
    timer: ReturnType<typeof setTimeout>;
    sentAt: number;
    peerId: string;
  }
>();
// Pending lsReqs we initiated.
const pendingLs = new Map<
  string,
  { resolve: (result: LsResult) => void; timer: ReturnType<typeof setTimeout> }
>();

interface WireHandlers {
  onXfReq?: (payload: XfReqRecv, peerId: string) => void;
  onXfChunk?: (payload: Uint8Array, peerId: string, meta: XfChunkMeta) => void;
  onXfErr?: (payload: XfErrPayload, peerId: string) => void;
  onXfQueued?: (payload: XfQueuedPayload, peerId: string) => void;
  onLsReq?: (payload: LsReqPayload, peerId: string) => void;
  onChat?: (payload: ChatPayload, peerId: string) => void;
}

let onXfReq: (payload: XfReqRecv, peerId: string) => void = () => {};
let onXfChunk: (payload: Uint8Array, peerId: string, meta: XfChunkMeta) => void = () => {};
let onXfErr: (payload: XfErrPayload, peerId: string) => void = () => {};
let onXfQueued: (payload: XfQueuedPayload, peerId: string) => void = () => {};
let onLsReq: (payload: LsReqPayload, peerId: string) => void = () => {};
let onChat: (payload: ChatPayload, peerId: string) => void = () => {};

export async function start(handlers: WireHandlers = {}) {
  if (started) return;
  onXfReq = handlers.onXfReq || (() => {});
  onXfChunk = handlers.onXfChunk || (() => {});
  onXfErr = handlers.onXfErr || (() => {});
  onXfQueued = handlers.onXfQueued || (() => {});
  onLsReq = handlers.onLsReq || (() => {});
  onChat = handlers.onChat || (() => {});

  await loadIdentity();
  room = await join(ROOM, { app: APP_ID });

  const sndSrch = channel<SearchQueryPayload>(ACT_SEARCH, handleSearchQuery);
  const sndHit = channel<HitPayload>(ACT_HIT, handleHit);
  const sndXfReq = channel<XfReqPayload>(ACT_XF_REQ, (p, peerId) =>
    onXfReq(p as XfReqRecv, peerId),
  );
  // xfChunk is binary: the chunk bytes are the message, and the framing
  // (reqId/seq/total/done/v) rides alongside as its `meta`.
  const chunks = room.byteChannel(ACT_XF_CHK);
  chunks.onMessage(({ from, bytes, meta }) =>
    onXfChunk(bytes, from, meta as unknown as XfChunkMeta),
  );
  const sndXfErr = channel<XfErrPayload>(ACT_XF_ERR, (p, peerId) => onXfErr(p, peerId));
  const sndXfQueued = channel<XfQueuedPayload>(ACT_XF_Q, (p, peerId) => onXfQueued(p, peerId));
  const sndLsReq = channel<LsReqPayload>(ACT_LS_REQ, handleLsReq);
  const sndLsResp = channel<LsRespPayload>(ACT_LS_RESP, handleLsResp);
  const sndChat = channel<ChatPayload>(ACT_CHAT, (p, peerId) => onChat(p, peerId));
  const sndPing = channel<PingPongPayload>(ACT_PING, handlePing);
  const sndPong = channel<PingPongPayload>(ACT_PONG, handlePong);

  Object.assign(send, {
    srch: (p: SearchQueryPayload) => sndSrch(p),
    hit: (p: HitPayload, peerId: string) => sndHit(p, peerId),
    xfReq: (p: XfReqPayload, peerId: string) => sndXfReq(p, peerId),
    xfChunk: (bytes: Uint8Array, meta: XfChunkMeta, peerId: string) =>
      chunks.send(bytes, peerId, meta as unknown as JsonValue),
    xfErr: (p: XfErrPayload, peerId: string) => sndXfErr(p, peerId),
    xfQueued: (p: XfQueuedPayload, peerId: string) => sndXfQueued(p, peerId),
    lsReq: (p: LsReqPayload, peerId: string) => sndLsReq(p, peerId),
    lsResp: (p: LsRespPayload, peerId: string) => sndLsResp(p, peerId),
    chat: (p: ChatPayload) => sndChat(p),
    ping: (p: PingPongPayload, peerId: string) => sndPing(p, peerId),
    pong: (p: PingPongPayload, peerId: string) => sndPong(p, peerId),
  });

  // Hello: announced to each peer as it comes in and on a heartbeat;
  // every side hears the others' on the same channel.
  const hello = room.channel(ACT_HELLO);
  hello.onMessage(({ from, data }) => peerState.upsert(from, data as unknown as HelloPayload));
  presence = hello.announce(helloValue(), { heartbeatMs: HEARTBEAT_MS });

  room.onLeave((peerId) => peerState.drop(peerId));

  started = true;
}

/** This peer's hello (null until the identity loads). */
function helloValue(): JsonValue {
  const id = currentIdentity();
  if (!id) return null;
  const hello: HelloPayload = {
    v: PROTOCOL_VERSION,
    pubkey: id.pubkey,
    screenName: id.screenName || "anon",
    libCount: library.size(),
    ts: Date.now(),
  };
  return hello as unknown as JsonValue;
}

/** A JSON channel of the room as Wire's send function; `recv` hears it.
 *  The payload shapes above are Wire's protocol, all plain JSON. */
function channel<T>(
  name: string,
  recv?: (data: T, peerId: string) => void,
): (data: T, peerId?: string) => void {
  if (!room) throw new Error("[wire/net] channel opened before room is ready");
  const ch = room.channel(name);
  if (recv) ch.onMessage(({ from, data }) => recv(data as unknown as T, from));
  return (data, peerId) => ch.send(data as unknown as JsonValue, peerId);
}

// Force a presence re-broadcast — call this after the local library
// catalog count changes so peers see the new libCount immediately.
export function announceLibrary() {
  presence?.update(helloValue());
}

export function isStarted() {
  return started;
}

export function stop() {
  presence?.stop();
  presence = null;
  room?.leave();
  room = null;
  for (const { timer } of pendingSearches.values()) clearTimeout(timer);
  for (const { timer } of pendingPings.values()) clearTimeout(timer);
  for (const { timer } of pendingLs.values()) clearTimeout(timer);
  pendingSearches.clear();
  pendingPings.clear();
  pendingLs.clear();
  started = false;
}

// ── Search ─────────────────────────────────────────────────────────

// Initiate a search. `onHit` fires for each result peer (`payload`,
// `peerId`). Returns the reqId.
export function search(
  query: string,
  kind: string | null,
  onHit: (payload: HitPayload, peerId: string) => void,
): string | null {
  if (!started) return null;
  const reqId = newReqId();
  pendingSearches.set(reqId, {
    onHit,
    timer: setTimeout(() => pendingSearches.delete(reqId), REQ_TIMEOUT_MS),
  });
  const id = currentIdentity();
  try {
    send.srch({
      v: PROTOCOL_VERSION,
      reqId,
      query,
      kind: kind || null,
      fromPubkey: id?.pubkey,
      ts: Date.now(),
    });
  } catch (e) {
    console.warn("[wire/net] search send failed", e);
  }
  return reqId;
}

// Cancel a search by reqId — stop accepting hits.
export function cancelSearch(reqId: string) {
  const entry = pendingSearches.get(reqId);
  if (!entry) return;
  clearTimeout(entry.timer);
  pendingSearches.delete(reqId);
}

function handleSearchQuery(payload: SearchQueryPayload, peerId: string) {
  if (!payload || payload.v !== PROTOCOL_VERSION) return;
  const id = currentIdentity();
  // Defensive self-filter: Trystero doesn't loop sends but be safe.
  if (payload.fromPubkey && id && payload.fromPubkey === id.pubkey) return;

  // payload.kind is peer-supplied and only loosely validated (it's a free-
  // text search filter, not guaranteed to be one of library's Kind
  // literals) — library.search itself just no-op-filters on a kind it
  // doesn't recognize, so this cast is safe.
  const files = library.search(payload.query, (payload.kind as Kind | null) || null, 50);
  if (!files.length) return;
  try {
    send.hit(
      {
        v: PROTOCOL_VERSION,
        reqId: payload.reqId,
        fromPubkey: id?.pubkey,
        screenName: id?.screenName || "anon",
        files,
      },
      peerId,
    );
  } catch (e) {
    console.warn("[wire/net] hit send failed", e);
  }
}

function handleHit(payload: HitPayload, peerId: string) {
  const entry = pendingSearches.get(payload?.reqId);
  if (!entry) return; // late or cancelled
  try {
    entry.onHit(payload, peerId);
  } catch (e) {
    console.warn("[wire/net] onHit handler threw", e);
  }
}

// ── Browse (lsReq/lsResp) ──────────────────────────────────────────

export function lsReq(peerId: string, path: string): Promise<LsResult> {
  if (!started || !peerId) return Promise.resolve({ ok: false, error: "EOFFLINE" });
  const reqId = newReqId();
  return new Promise<LsResult>((resolve) => {
    const timer = setTimeout(() => {
      pendingLs.delete(reqId);
      resolve({ ok: false, error: "ETIMEDOUT" });
    }, REQ_TIMEOUT_MS);
    pendingLs.set(reqId, { resolve, timer });
    try {
      send.lsReq({ v: PROTOCOL_VERSION, reqId, path }, peerId);
    } catch {
      clearTimeout(timer);
      pendingLs.delete(reqId);
      resolve({ ok: false, error: "ESEND" });
    }
  });
}

async function handleLsReq(payload: LsReqPayload, peerId: string) {
  if (!payload || payload.v !== PROTOCOL_VERSION) return;
  let entries: ListEntry[] | undefined;
  try {
    entries = await library.listTree(payload.path);
  } catch (e) {
    const code = (e as { code?: string } | undefined)?.code;
    try {
      send.lsResp(
        {
          v: PROTOCOL_VERSION,
          reqId: payload.reqId,
          path: payload.path,
          error: code || "EINTERNAL",
        },
        peerId,
      );
    } catch {}
    return;
  }
  try {
    send.lsResp({ v: PROTOCOL_VERSION, reqId: payload.reqId, path: payload.path, entries }, peerId);
  } catch (e) {
    console.warn("[wire/net] lsResp send failed", e);
  }
  onLsReq(payload, peerId);
}

function handleLsResp(payload: LsRespPayload) {
  const entry = pendingLs.get(payload?.reqId);
  if (!entry) return;
  clearTimeout(entry.timer);
  pendingLs.delete(payload.reqId);
  if (payload.error) entry.resolve({ ok: false, error: payload.error });
  else entry.resolve({ ok: true, entries: payload.entries, path: payload.path });
}

// ── Ping (RTT) ─────────────────────────────────────────────────────

// Returns Promise<rttMs> or null on timeout.
export function ping(peerId: string): Promise<number | null> {
  if (!started || !peerId) return Promise.resolve(null);
  const reqId = newReqId();
  const sentAt = performance.now();
  return new Promise<number | null>((resolve) => {
    const timer = setTimeout(() => {
      pendingPings.delete(reqId);
      resolve(null);
    }, 5000);
    pendingPings.set(reqId, { resolve, timer, sentAt, peerId });
    try {
      send.ping({ v: PROTOCOL_VERSION, reqId, ts: sentAt }, peerId);
    } catch {
      clearTimeout(timer);
      pendingPings.delete(reqId);
      resolve(null);
    }
  });
}

function handlePing(payload: PingPongPayload, peerId: string) {
  if (!payload || payload.v !== PROTOCOL_VERSION) return;
  try {
    send.pong({ v: PROTOCOL_VERSION, reqId: payload.reqId, ts: payload.ts }, peerId);
  } catch {}
}

function handlePong(payload: PingPongPayload) {
  const entry = pendingPings.get(payload?.reqId);
  if (!entry) return;
  clearTimeout(entry.timer);
  pendingPings.delete(payload.reqId);
  const rtt = performance.now() - entry.sentAt;
  peerState.setPing(entry.peerId, rtt);
  entry.resolve(rtt);
}

// ── Chat passthrough ───────────────────────────────────────────────

export function sendChat(body: string) {
  if (!started) return;
  const id = currentIdentity();
  if (!id) return;
  try {
    send.chat({
      v: PROTOCOL_VERSION,
      fromPubkey: id.pubkey,
      screenName: id.screenName || "anon",
      body: String(body || "").slice(0, 1000),
      ts: Date.now(),
    });
  } catch (e) {
    console.warn("[wire/net] chat send failed", e);
  }
}
