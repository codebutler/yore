// YoreNet transport for Wire (sdk/net/rooms.ts). Owns the yore-wire room
// lifecycle, channel wiring, presence announce (hello), search broadcast + result
// correlation, RTT pings. Feature modules (library, transfer, lobby,
// wishlist) plug in via callbacks passed to start().

import { join, type Announcement, type Room } from "../../sdk/net/rooms.ts";
import { peerKeys } from "../../sdk/net/peer-keys.ts";
import { publicIdentity as loadIdentity, currentIdentity } from "../../sdk/system/identity.ts";
import { AsyncRetirement } from "../../sdk/std/async-retirement.ts";
import type { JsonValue } from "../../sdk/std/json-value.ts";

import * as peerState from "./peer-state.ts";
import * as library from "./library.ts";
import type { Kind, SearchHit, ListEntry, Meta } from "./library.ts";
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

// Browse requests settle as offline, a local timeout/send failure, or an
// admitted peer listing. Pending map entries retain this exact result contract.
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

// Received transfer hints remain opaque: transfer.ts owns their existing
// Number conversion and truthiness/strict-hash comparison policy.
interface XfReqRecv {
  reqId: string;
  path: string;
  offset?: unknown;
  length?: unknown;
  hash?: unknown;
}
interface HitRecv {
  reqId: string;
  fromPubkey?: string | null | false | 0;
  screenName: string;
  files?: SearchHit[] | null;
}
interface XfErrRecv {
  reqId: string;
  error: string;
}
interface XfQueuedRecv {
  reqId: string;
  position: number;
}
interface ChatRecv {
  body: string;
  fromPubkey: string;
  screenName?: string;
  ts?: number;
}

// Framing for an xfChunk send — rides as the byte channel's `meta`
// alongside the chunk bytes (see the ACT_XF_CHK wiring below).
interface XfChunkMeta {
  v: number;
  reqId: string;
  seq: number;
  total: number;
  done: boolean;
  /** The length of the whole file, whatever part of it was asked for. */
  size: number;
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

interface WireRun {
  room: Room | null;
  presence: Announcement | null;
  retirement: AsyncRetirement;
  active: boolean;
  startup?: Promise<void>;
}
let activeRun: WireRun | null = null;
let stopReceipt: Promise<void> | null = null;
let started = false;
function current(run: WireRun): boolean {
  return run.active && activeRun === run;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function optionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}
function optionalNumber(value: unknown): value is number | undefined {
  return value === undefined || typeof value === "number";
}
function kind(value: unknown): value is Kind {
  return (
    value === "audio" ||
    value === "image" ||
    value === "video" ||
    value === "doc" ||
    value === "archive" ||
    value === "other"
  );
}
function metadata(value: unknown): value is Meta {
  if (value === null) return true;
  if (!record(value)) return false;
  // The parser's union has optional audio tags as well as image/document
  // fields. Validate every declared field, retaining unrelated peer metadata.
  return (
    ["title", "artist", "album", "albumArtist", "genre", "format"].every((key) =>
      optionalString(value[key]),
    ) &&
    [
      "trackNo",
      "year",
      "bitrateKbps",
      "sampleRateHz",
      "channels",
      "durationSec",
      "width",
      "height",
      "lineCount",
    ].every((key) => optionalNumber(value[key]))
  );
}
function searchHit(value: unknown): value is SearchHit {
  return (
    record(value) &&
    typeof value.name === "string" &&
    typeof value.size === "number" &&
    typeof value.ext === "string" &&
    kind(value.kind) &&
    (value.mime === null || typeof value.mime === "string") &&
    typeof value.path === "string" &&
    (value.hash === null || typeof value.hash === "string") &&
    metadata(value.meta)
  );
}
function emptyField(value: unknown): value is undefined | null | false | 0 | "" {
  return value === undefined || value === null || value === false || value === 0 || value === "";
}
function hit(value: unknown): value is HitRecv {
  return (
    record(value) &&
    typeof value.reqId === "string" &&
    typeof value.screenName === "string" &&
    (emptyField(value.fromPubkey) || typeof value.fromPubkey === "string") &&
    (value.files === undefined ||
      value.files === null ||
      (Array.isArray(value.files) && value.files.every(searchHit)))
  );
}
function listEntry(value: unknown): value is ListEntry {
  return (
    record(value) &&
    typeof value.name === "string" &&
    (value.kind === "folder" ||
      (value.kind === "file" &&
        typeof value.size === "number" &&
        typeof value.ext === "string" &&
        (value.hash === null || typeof value.hash === "string")))
  );
}
function listEntries(value: unknown): value is ListEntry[] | undefined {
  return value === undefined || (Array.isArray(value) && value.every(listEntry));
}
function transferRequest(value: unknown): value is XfReqRecv {
  return record(value) && typeof value.reqId === "string" && typeof value.path === "string";
}
function transferError(value: unknown): value is XfErrRecv {
  return record(value) && typeof value.reqId === "string" && typeof value.error === "string";
}
function transferQueued(value: unknown): value is XfQueuedRecv {
  return record(value) && typeof value.reqId === "string" && typeof value.position === "number";
}
function chat(value: unknown): value is ChatRecv {
  return (
    record(value) &&
    typeof value.body === "string" &&
    typeof value.fromPubkey === "string" &&
    optionalString(value.screenName) &&
    optionalNumber(value.ts)
  );
}
function hello(
  value: unknown,
): value is { pubkey: string; screenName?: string; libCount?: number } {
  return (
    record(value) &&
    typeof value.pubkey === "string" &&
    optionalString(value.screenName) &&
    optionalNumber(value.libCount)
  );
}
function lsRequest(value: unknown): value is LsReqPayload {
  return (
    record(value) &&
    value.v === PROTOCOL_VERSION &&
    typeof value.reqId === "string" &&
    typeof value.path === "string"
  );
}
function pingRequest(value: unknown): value is PingPongPayload {
  return (
    record(value) &&
    value.v === PROTOCOL_VERSION &&
    typeof value.reqId === "string" &&
    typeof value.ts === "number"
  );
}
function own(run: WireRun, completion: unknown): void {
  if (completion instanceof Promise) run.retirement.own(completion);
}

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
function senderNotReady(): never {
  throw new TypeError("[wire/net] sender used before start");
}
export const send: WireSenders = {
  srch: senderNotReady,
  hit: senderNotReady,
  xfReq: senderNotReady,
  xfChunk: senderNotReady,
  xfErr: senderNotReady,
  xfQueued: senderNotReady,
  lsReq: senderNotReady,
  lsResp: senderNotReady,
  chat: senderNotReady,
  ping: senderNotReady,
  pong: senderNotReady,
};

// Pending searches initiated by the local user. Each maps reqId →
// { onHit, timer }. Late hits (after timeout) are silently dropped.
const pendingSearches = new Map<
  string,
  { onHit: (payload: HitRecv, peerId: string) => unknown; timer: ReturnType<typeof setTimeout> }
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
  { resolve: (result: LsResult) => void; timer: ReturnType<typeof setTimeout>; peerId: string }
>();

interface WireHandlers {
  onXfReq?: (payload: XfReqRecv, peerId: string) => unknown;
  onXfChunk?: (payload: Uint8Array, peerId: string, meta: unknown) => unknown;
  onXfErr?: (payload: XfErrRecv, peerId: string) => unknown;
  onXfQueued?: (payload: XfQueuedRecv, peerId: string) => unknown;
  onLsReq?: (payload: LsReqPayload, peerId: string) => unknown;
  onChat?: (payload: ChatRecv, peerId: string) => unknown;
}

export function start(handlers: WireHandlers = {}): Promise<void> {
  if (activeRun?.active) return activeRun.startup ?? Promise.resolve();
  const run: WireRun = {
    room: null,
    presence: null,
    retirement: new AsyncRetirement(),
    active: true,
  };
  activeRun = run;
  stopReceipt = null;
  const startup = startRun(run, handlers).catch((error: unknown) => {
    run.active = false;
    try {
      run.room?.leave();
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], "Wire startup and room cleanup failed");
    }
    throw error;
  });
  run.startup = startup;
  run.retirement.own(startup);
  return startup;
}
async function startRun(run: WireRun, handlers: WireHandlers): Promise<void> {
  const onXfReq = handlers.onXfReq || (() => {});
  const onXfChunk = handlers.onXfChunk || (() => {});
  const onXfErr = handlers.onXfErr || (() => {});
  const onXfQueued = handlers.onXfQueued || (() => {});
  const onLsReq = handlers.onLsReq || (() => {});
  const onChat = handlers.onChat || (() => {});
  await loadIdentity();
  if (!current(run)) return;
  const joined = await join(ROOM, { app: APP_ID });
  if (!current(run)) {
    joined.leave();
    return;
  }
  run.room = joined;
  peerState.prove(peerKeys(joined));

  const sndSrch = channel(run, ACT_SEARCH, (data, peer) => {
    handleSearchQuery(data, peer, sndHit);
  });
  const sndHit = channel(run, ACT_HIT, (data, peer) => {
    handleHit(run, data, peer);
  });
  const sndXfReq = channel(run, ACT_XF_REQ, (data, peer) => {
    if (transferRequest(data)) own(run, onXfReq(data, peer));
  });
  const chunks = joined.byteChannel(ACT_XF_CHK);
  chunks.onMessage(({ from, bytes, meta }) => {
    if (run.active) own(run, onXfChunk(bytes, from, meta));
  });
  const sndXfErr = channel(run, ACT_XF_ERR, (data, peer) => {
    if (transferError(data)) own(run, onXfErr(data, peer));
  });
  const sndXfQueued = channel(run, ACT_XF_Q, (data, peer) => {
    if (transferQueued(data)) own(run, onXfQueued(data, peer));
  });
  const sndLsReq = channel(run, ACT_LS_REQ, (data, peer) =>
    handleLsReq(run, data, peer, sndLsResp, onLsReq),
  );
  const sndLsResp = channel(run, ACT_LS_RESP, handleLsResp);
  const sndChat = channel(run, ACT_CHAT, (data, peer) => {
    if (chat(data)) own(run, onChat(data, peer));
  });
  const sndPing = channel(run, ACT_PING, (data, peer) => {
    handlePing(data, peer, sndPong);
  });
  const sndPong = channel(run, ACT_PONG, handlePong);

  Object.assign(send, {
    srch: (p: SearchQueryPayload) => {
      sndSrch(p);
    },
    hit: (p: HitPayload, peerId: string) => {
      sndHit(p, peerId);
    },
    xfReq: (p: XfReqPayload, peerId: string) => {
      sndXfReq(p, peerId);
    },
    xfChunk: (bytes: Uint8Array, meta: XfChunkMeta, peerId: string) => {
      chunks.send(bytes, peerId, wireJson(meta));
    },
    xfErr: (p: XfErrPayload, peerId: string) => {
      sndXfErr(p, peerId);
    },
    xfQueued: (p: XfQueuedPayload, peerId: string) => {
      sndXfQueued(p, peerId);
    },
    lsReq: (p: LsReqPayload, peerId: string) => {
      sndLsReq(p, peerId);
    },
    lsResp: (p: LsRespPayload, peerId: string) => {
      sndLsResp(p, peerId);
    },
    chat: (p: ChatPayload) => {
      sndChat(p);
    },
    ping: (p: PingPongPayload, peerId: string) => {
      sndPing(p, peerId);
    },
    pong: (p: PingPongPayload, peerId: string) => {
      sndPong(p, peerId);
    },
  });

  // Hello: announced to each peer as it comes in and on a heartbeat;
  // every side hears the others' on the same channel.
  const presenceChannel = joined.channel(ACT_HELLO);
  presenceChannel.onMessage(({ from, data }) => {
    if (run.active && hello(data)) peerState.upsert(from, data);
  });
  run.presence = presenceChannel.announce(helloValue(), { heartbeatMs: HEARTBEAT_MS });
  if (!current(run)) {
    run.presence.stop();
    joined.leave();
    return;
  }

  joined.onLeave((peerId) => {
    if (run.active) peerState.drop(peerId);
  });

  if (current(run)) started = true;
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
  return wireJson(hello);
}

type OutgoingPayload =
  | HelloPayload
  | SearchQueryPayload
  | HitPayload
  | LsReqPayload
  | LsRespPayload
  | XfReqPayload
  | XfChunkMeta
  | XfErrPayload
  | XfQueuedPayload
  | ChatPayload
  | PingPongPayload;
function wireJson(value: OutgoingPayload): JsonValue {
  // These are the app's maintained, locally produced JSON DTOs. Optional
  // undefined properties are omitted by the existing network serializer;
  // loopback admission allows them too. Keep the original object/metadata
  // rather than cloning or normalizing it to match the SDK declaration.
  return value as unknown as JsonValue;
}
/** Outbound DTO typing never admits inbound data: every receiver starts unknown. */
function channel(
  run: WireRun,
  name: string,
  recv?: (data: unknown, peerId: string) => unknown,
): (data: OutgoingPayload, peerId?: string) => void {
  if (!run.room) throw new Error("[wire/net] channel opened before room is ready");
  const ch = run.room.channel(name);
  if (recv)
    ch.onMessage(({ from, data }) => {
      if (run.active) own(run, recv(data, from));
    });
  return (data, peerId) => {
    ch.send(wireJson(data), peerId);
  };
}

// Force a presence re-broadcast — call this after the local library
// catalog count changes so peers see the new libCount immediately.
export function announceLibrary() {
  activeRun?.presence?.update(helloValue());
}

export function isStarted() {
  return started;
}

export function stop(): Promise<void> {
  const run = activeRun;
  if (!run) return stopReceipt ?? Promise.resolve();
  const settlement: { resolve?: () => void; reject?: (error: unknown) => void } = {};
  const receipt = new Promise<void>((resolve, reject) => {
    settlement.resolve = resolve;
    settlement.reject = reject;
  });
  stopReceipt = receipt;
  const resolve = settlement.resolve;
  const reject = settlement.reject;
  if (!resolve || !reject) throw new Error("Wire stop completion was not initialized");
  run.active = false;
  activeRun = null;
  let failed = false;
  let primary: unknown;
  try {
    run.presence?.stop();
    run.room?.leave();
    for (const { timer } of pendingSearches.values()) clearTimeout(timer);
    for (const { timer, resolve: finish } of pendingPings.values()) {
      clearTimeout(timer);
      finish(null);
    }
    for (const { timer, resolve: finish } of pendingLs.values()) {
      clearTimeout(timer);
      finish({ ok: false, error: "EOFFLINE" });
    }
    pendingSearches.clear();
    pendingPings.clear();
    pendingLs.clear();
    started = false;
  } catch (error) {
    failed = true;
    primary = error;
  }
  run.retirement.settled().then(
    () => {
      if (failed) reject(primary);
      else resolve();
    },
    (error: unknown) => {
      reject(
        failed && primary !== error
          ? new AggregateError([primary, error], "Wire stop and subscriber retirement failed")
          : error,
      );
    },
  );
  return receipt;
}

// ── Search ─────────────────────────────────────────────────────────

// Initiate a search. `onHit` fires for each result peer (`payload`,
// `peerId`). Returns the reqId.
export function search(
  query: string,
  kind: string | null,
  onHit: (payload: HitRecv, peerId: string) => unknown,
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

function handleSearchQuery(payload: unknown, peerId: string, respond: WireSenders["hit"]): void {
  if (
    !record(payload) ||
    payload.v !== PROTOCOL_VERSION ||
    typeof payload.reqId !== "string" ||
    typeof payload.query !== "string"
  )
    return;
  const id = currentIdentity();
  // Defensive self-filter: Trystero doesn't loop sends but be safe.
  if (payload.fromPubkey && id && payload.fromPubkey === id.pubkey) return;

  const filter = kind(payload.kind) ? payload.kind : null;
  // The library's closed kind equality already produced no hits for any
  // unsupported truthy filter. Falsy filters retain its unfiltered behavior.
  if (payload.kind && filter === null) return;
  const files = library.search(payload.query, filter, 50);
  if (!files.length) return;
  try {
    respond(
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

function handleHit(run: WireRun, payload: unknown, peerId: string) {
  if (!hit(payload)) return;
  const entry = pendingSearches.get(payload.reqId);
  if (!entry) return; // late or cancelled
  try {
    own(run, entry.onHit(payload, peerId));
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
    pendingLs.set(reqId, { resolve, timer, peerId });
    try {
      send.lsReq({ v: PROTOCOL_VERSION, reqId, path }, peerId);
    } catch {
      clearTimeout(timer);
      pendingLs.delete(reqId);
      resolve({ ok: false, error: "ESEND" });
    }
  });
}

async function handleLsReq(
  run: WireRun,
  payload: unknown,
  peerId: string,
  respond: WireSenders["lsResp"],
  notify: NonNullable<WireHandlers["onLsReq"]>,
): Promise<void> {
  if (!lsRequest(payload)) return;
  let entries: ListEntry[] | undefined;
  try {
    entries = await library.listTree(payload.path);
  } catch (e) {
    if (!run.active) return;
    const code = record(e) ? e.code : undefined;
    try {
      respond(
        {
          v: PROTOCOL_VERSION,
          reqId: payload.reqId,
          path: payload.path,
          error: typeof code === "string" && code ? code : "EINTERNAL",
        },
        peerId,
      );
    } catch {}
    return;
  }
  if (!run.active) return;
  try {
    respond({ v: PROTOCOL_VERSION, reqId: payload.reqId, path: payload.path, entries }, peerId);
  } catch (e) {
    console.warn("[wire/net] lsResp send failed", e);
  }
  own(run, notify(payload, peerId));
}

function handleLsResp(payload: unknown, peerId: string) {
  if (!record(payload) || typeof payload.reqId !== "string") return;
  const entry = pendingLs.get(payload.reqId);
  if (entry?.peerId !== peerId) return;
  if (!optionalString(payload.error)) return;
  if (payload.error) {
    clearTimeout(entry.timer);
    pendingLs.delete(payload.reqId);
    entry.resolve({ ok: false, error: payload.error });
    return;
  }
  const path = payload.path;
  const entries = payload.entries;
  if (!optionalString(path) || !listEntries(entries)) return;
  clearTimeout(entry.timer);
  pendingLs.delete(payload.reqId);
  entry.resolve({ ok: true, entries, path });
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

function handlePing(payload: unknown, peerId: string, respond: WireSenders["pong"]) {
  if (!pingRequest(payload)) return;
  try {
    respond({ v: PROTOCOL_VERSION, reqId: payload.reqId, ts: payload.ts }, peerId);
  } catch {}
}

function handlePong(payload: unknown) {
  if (!record(payload) || typeof payload.reqId !== "string") return;
  const entry = pendingPings.get(payload.reqId);
  if (!entry) return;
  clearTimeout(entry.timer);
  pendingPings.delete(payload.reqId);
  const rtt = performance.now() - entry.sentAt;
  peerState.setPing(entry.peerId, rtt);
  entry.resolve(rtt);
}

// ── Chat passthrough ───────────────────────────────────────────────

export function sendChat(body: unknown) {
  if (!started) return;
  const id = currentIdentity();
  if (!id) return;
  try {
    send.chat({
      v: PROTOCOL_VERSION,
      fromPubkey: id.pubkey,
      screenName: id.screenName || "anon",
      // Public chat input keeps native String conversion, including legacy object hooks.
      // oxlint-disable-next-line typescript/no-base-to-string
      body: String(body || "").slice(0, 1000),
      ts: Date.now(),
    });
  } catch (e) {
    console.warn("[wire/net] chat send failed", e);
  }
}
