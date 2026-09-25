// Trystero transport for Wire. Owns the yore-wire room lifecycle, action
// wiring, presence broadcast (hello), search broadcast + result
// correlation, RTT pings. Feature modules (library, transfer, lobby,
// wishlist) plug in via callbacks passed to start().

import { ensureOnline, getTrystero } from "../../../sdk/system/yorenet.ts";
import { installPresenceProtocol } from "../../../sdk/system/presence/internal/protocol.ts";
import {
  loadOrCreate as loadIdentity,
  current as currentIdentity,
} from "../../../sdk/system/identity.ts";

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

// Framing for an xfChunk send — rides in Trystero's metadata channel
// alongside the binary chunk bytes (see the ACT_XF_CHK wiring below).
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

// A Trystero action pair — [sender, registerReceiver]. Loose structural
// shape of the Trystero room + its action pairs, same reasoning as
// js/apps/beacon/service/net.ts's BeaconRoom / js/apps/chirp/service/net.ts's ChirpAction: this
// module only ever calls these members, so a narrow local interface
// (rather than importing Trystero's full generic Room type) is the
// right level of typing here.
type WireAction<T = unknown> = [
  (data: T, peerId?: string, metadata?: unknown) => void,
  (fn: (data: T, peerId: string, metadata?: unknown) => void) => void,
];
interface TrysteroRoom {
  onPeerLeave: (fn: (peerId: string) => void) => void;
  makeAction: <T = unknown>(name: string) => WireAction<T>;
  leave: () => void;
}

interface WirePresenceHandle {
  announce: (targetPeerId?: string) => void;
  stop: () => void;
}

let room: TrysteroRoom | null = null;
let presence: WirePresenceHandle | null = null;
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
  onXfChunk?: (payload: ArrayBuffer, peerId: string, meta: XfChunkMeta) => void;
  onXfErr?: (payload: XfErrPayload, peerId: string) => void;
  onXfQueued?: (payload: XfQueuedPayload, peerId: string) => void;
  onLsReq?: (payload: LsReqPayload, peerId: string) => void;
  onChat?: (payload: ChatPayload, peerId: string) => void;
}

let onXfReq: (payload: XfReqRecv, peerId: string) => void = () => {};
let onXfChunk: (payload: ArrayBuffer, peerId: string, meta: XfChunkMeta) => void = () => {};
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

  await ensureOnline();
  await loadIdentity();

  const trystero = getTrystero();
  room = trystero.joinRoom({ appId: APP_ID }, ROOM) as unknown as TrysteroRoom;

  const [,] = makeAction(ACT_HELLO); // owned by presence; placeholder
  const [sndSrch] = makeAction<SearchQueryPayload>(ACT_SEARCH, handleSearchQuery);
  const [sndHit] = makeAction<HitPayload>(ACT_HIT, handleHit);
  const [sndXfReq] = makeAction<XfReqPayload>(ACT_XF_REQ, (p, peerId) =>
    onXfReq(p as XfReqRecv, peerId),
  );
  // xfChunk is wire-binary: the chunk bytes are the payload, framing
  // (reqId/seq/total/done/v) rides in Trystero's metadata channel.
  // We can't pack a Uint8Array inside a JSON object — Trystero
  // would stringify it into {"0":1,…} and the receiver could no longer
  // reconstruct the bytes.
  //
  // Trystero reassembles a sent Uint8Array into an ArrayBuffer on the
  // receiving end (transfer.ts's handleIncomingChunk is typed — and
  // defensively instanceof-checks — for exactly that), so the receive
  // side is typed/cast to ArrayBuffer while the send side stays
  // Uint8Array (what's actually handed to Trystero).
  const [sndXfChunk] = makeAction<Uint8Array>(ACT_XF_CHK, (bytes, peerId, meta) =>
    onXfChunk(bytes as unknown as ArrayBuffer, peerId as string, meta as XfChunkMeta),
  );
  const [sndXfErr] = makeAction<XfErrPayload>(ACT_XF_ERR, (p, peerId) => onXfErr(p, peerId));
  const [sndXfQueued] = makeAction<XfQueuedPayload>(ACT_XF_Q, (p, peerId) => onXfQueued(p, peerId));
  const [sndLsReq] = makeAction<LsReqPayload>(ACT_LS_REQ, handleLsReq);
  const [sndLsResp] = makeAction<LsRespPayload>(ACT_LS_RESP, handleLsResp);
  const [sndChat] = makeAction<ChatPayload>(ACT_CHAT, (p, peerId) => onChat(p, peerId));
  const [sndPing] = makeAction<PingPongPayload>(ACT_PING, handlePing);
  const [sndPong] = makeAction<PingPongPayload>(ACT_PONG, handlePong);

  Object.assign(send, {
    srch: (p: SearchQueryPayload) => sndSrch(p),
    hit: (p: HitPayload, peerId: string) => sndHit(p, peerId),
    xfReq: (p: XfReqPayload, peerId: string) => sndXfReq(p, peerId),
    xfChunk: (bytes: Uint8Array, meta: XfChunkMeta, peerId: string) =>
      sndXfChunk(bytes, peerId, meta),
    xfErr: (p: XfErrPayload, peerId: string) => sndXfErr(p, peerId),
    xfQueued: (p: XfQueuedPayload, peerId: string) => sndXfQueued(p, peerId),
    lsReq: (p: LsReqPayload, peerId: string) => sndLsReq(p, peerId),
    lsResp: (p: LsRespPayload, peerId: string) => sndLsResp(p, peerId),
    chat: (p: ChatPayload) => sndChat(p),
    ping: (p: PingPongPayload, peerId: string) => sndPing(p, peerId),
    pong: (p: PingPongPayload, peerId: string) => sndPong(p, peerId),
  });

  presence = installPresenceProtocol(
    room as unknown as Parameters<typeof installPresenceProtocol>[0],
    {
      action: ACT_HELLO,
      heartbeatMs: HEARTBEAT_MS,
      build: () => {
        const id = currentIdentity();
        if (!id) return null;
        return {
          v: PROTOCOL_VERSION,
          pubkey: id.signingPubkey,
          screenName: id.screenName || "anon",
          libCount: library.size(),
          ts: Date.now(),
        };
      },
      recv: (payload: unknown, peerId: string) => peerState.upsert(peerId, payload as HelloPayload),
    },
  );

  room?.onPeerLeave?.((peerId: string) => peerState.drop(peerId));

  started = true;
}

function makeAction<T = unknown>(
  name: string,
  recv?: (data: T, peerId: string, metadata?: unknown) => void,
): WireAction<T> {
  if (!room) throw new Error("[wire/net] makeAction called before room is ready");
  const pair = room.makeAction<T>(name);
  if (recv) pair[1](recv);
  return pair;
}

// Force a presence re-broadcast — call this after the local library
// catalog count changes so peers see the new libCount immediately.
export function announceLibrary() {
  presence?.announce();
}

export function isStarted() {
  return started;
}

export function stop() {
  presence?.stop?.();
  presence = null;
  if (room) {
    try {
      room.leave();
    } catch {}
    room = null;
  }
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
      fromPubkey: id?.signingPubkey,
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
  if (payload.fromPubkey && id && payload.fromPubkey === id.signingPubkey) return;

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
        fromPubkey: id?.signingPubkey,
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
      fromPubkey: id.signingPubkey,
      screenName: id.screenName || "anon",
      body: String(body || "").slice(0, 1000),
      ts: Date.now(),
    });
  } catch (e) {
    console.warn("[wire/net] chat send failed", e);
  }
}
