// Trystero transport for Wire. Owns the cb-wire room lifecycle, action
// wiring, presence broadcast (hello), search broadcast + result
// correlation, RTT pings. Feature modules (library, transfer, lobby,
// wishlist) plug in via callbacks passed to start().

import { ensureOnline, getTrystero } from "../../network/index.js";
import { installPresenceProtocol } from "../../network/presence.js";
import { loadOrCreate as loadIdentity, current as currentIdentity } from "../../identity.js";

import * as peerState from "./peer-state.js";
import * as library from "./library.js";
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
} from "./protocol.js";

let room = null;
let presence = null;
let started = false;

// Senders are populated by start(). Other modules import { send } and
// call send.xfChunk(...), send.hit(...), etc.
export const send = {};

// Pending searches initiated by the local user. Each maps reqId →
// { onHit, timer }. Late hits (after timeout) are silently dropped.
const pendingSearches = new Map();
// Pending pings keyed by reqId.
const pendingPings = new Map();
// Pending lsReqs we initiated.
const pendingLs = new Map();

let onXfReq = null;
let onXfChunk = null;
let onXfErr = null;
let onXfQueued = null;
let onLsReq = null;
let onChat = null;

export async function start(handlers = {}) {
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
  room = trystero.joinRoom({ appId: APP_ID }, ROOM);

  const [,] = makeAction(ACT_HELLO); // owned by presence; placeholder
  const [sndSrch] = makeAction(ACT_SEARCH, handleSearchQuery);
  const [sndHit] = makeAction(ACT_HIT, handleHit);
  const [sndXfReq] = makeAction(ACT_XF_REQ, (p, peerId) => onXfReq(p, peerId));
  // xfChunk is wire-binary: the chunk bytes are the payload, framing
  // (reqId/seq/total/done/v) rides in Trystero's metadata channel.
  // We can't pack a Uint8Array inside a JSON object — Trystero
  // would stringify it into {"0":1,…} and the receiver could no longer
  // reconstruct the bytes.
  const [sndXfChunk] = makeAction(ACT_XF_CHK, (bytes, peerId, meta) =>
    onXfChunk(bytes, peerId, meta),
  );
  const [sndXfErr] = makeAction(ACT_XF_ERR, (p, peerId) => onXfErr(p, peerId));
  const [sndXfQueued] = makeAction(ACT_XF_Q, (p, peerId) => onXfQueued(p, peerId));
  const [sndLsReq] = makeAction(ACT_LS_REQ, handleLsReq);
  const [sndLsResp] = makeAction(ACT_LS_RESP, handleLsResp);
  const [sndChat] = makeAction(ACT_CHAT, (p, peerId) => onChat(p, peerId));
  const [sndPing] = makeAction(ACT_PING, handlePing);
  const [sndPong] = makeAction(ACT_PONG, handlePong);

  Object.assign(send, {
    srch: (p) => sndSrch(p),
    hit: (p, peerId) => sndHit(p, peerId),
    xfReq: (p, peerId) => sndXfReq(p, peerId),
    xfChunk: (bytes, meta, peerId) => sndXfChunk(bytes, peerId, meta),
    xfErr: (p, peerId) => sndXfErr(p, peerId),
    xfQueued: (p, peerId) => sndXfQueued(p, peerId),
    lsReq: (p, peerId) => sndLsReq(p, peerId),
    lsResp: (p, peerId) => sndLsResp(p, peerId),
    chat: (p) => sndChat(p),
    ping: (p, peerId) => sndPing(p, peerId),
    pong: (p, peerId) => sndPong(p, peerId),
  });

  presence = installPresenceProtocol(room, {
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
    recv: (payload, peerId) => peerState.upsert(peerId, payload),
  });

  room.onPeerLeave?.((peerId) => peerState.drop(peerId));

  started = true;
}

function makeAction(name, recv) {
  const pair = room.makeAction(name);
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
export function search(query, kind, onHit) {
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
export function cancelSearch(reqId) {
  const entry = pendingSearches.get(reqId);
  if (!entry) return;
  clearTimeout(entry.timer);
  pendingSearches.delete(reqId);
}

function handleSearchQuery(payload, peerId) {
  if (!payload || payload.v !== PROTOCOL_VERSION) return;
  const id = currentIdentity();
  // Defensive self-filter: Trystero doesn't loop sends but be safe.
  if (payload.fromPubkey && id && payload.fromPubkey === id.signingPubkey) return;

  const files = library.search(payload.query, payload.kind || null, 50);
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

function handleHit(payload, peerId) {
  const entry = pendingSearches.get(payload?.reqId);
  if (!entry) return; // late or cancelled
  try {
    entry.onHit(payload, peerId);
  } catch (e) {
    console.warn("[wire/net] onHit handler threw", e);
  }
}

// ── Browse (lsReq/lsResp) ──────────────────────────────────────────

export function lsReq(peerId, path) {
  if (!started || !peerId) return Promise.resolve({ ok: false, error: "EOFFLINE" });
  const reqId = newReqId();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingLs.delete(reqId);
      resolve({ ok: false, error: "ETIMEDOUT" });
    }, REQ_TIMEOUT_MS);
    pendingLs.set(reqId, { resolve, timer });
    try {
      send.lsReq({ v: PROTOCOL_VERSION, reqId, path }, peerId);
    } catch (e) {
      clearTimeout(timer);
      pendingLs.delete(reqId);
      resolve({ ok: false, error: "ESEND" });
    }
  });
}

async function handleLsReq(payload, peerId) {
  if (!payload || payload.v !== PROTOCOL_VERSION) return;
  let entries;
  try {
    entries = await library.listTree(payload.path);
  } catch (e) {
    try {
      send.lsResp(
        {
          v: PROTOCOL_VERSION,
          reqId: payload.reqId,
          path: payload.path,
          error: e.code || "EINTERNAL",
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

function handleLsResp(payload) {
  const entry = pendingLs.get(payload?.reqId);
  if (!entry) return;
  clearTimeout(entry.timer);
  pendingLs.delete(payload.reqId);
  if (payload.error) entry.resolve({ ok: false, error: payload.error });
  else entry.resolve({ ok: true, entries: payload.entries, path: payload.path });
}

// ── Ping (RTT) ─────────────────────────────────────────────────────

// Returns Promise<rttMs> or null on timeout.
export function ping(peerId) {
  if (!started || !peerId) return Promise.resolve(null);
  const reqId = newReqId();
  const sentAt = performance.now();
  return new Promise((resolve) => {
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

function handlePing(payload, peerId) {
  if (!payload || payload.v !== PROTOCOL_VERSION) return;
  try {
    send.pong({ v: PROTOCOL_VERSION, reqId: payload.reqId, ts: payload.ts }, peerId);
  } catch {}
}

function handlePong(payload) {
  const entry = pendingPings.get(payload?.reqId);
  if (!entry) return;
  clearTimeout(entry.timer);
  pendingPings.delete(payload.reqId);
  const rtt = performance.now() - entry.sentAt;
  peerState.setPing(entry.peerId, rtt);
  entry.resolve(rtt);
}

// ── Chat passthrough ───────────────────────────────────────────────

export function sendChat(body) {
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
