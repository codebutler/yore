// Net-fs client. Sends `nfsReq` to a peer, awaits `nfsResp` correlated
// by reqId. Owns the pending-request map and a small list/read cache.
//
// Cache TTLs are short (5 s for listings) so the /Network folder feels
// live without hammering the network on every focus event or keystroke.

import { getActions, findPeerByPubkey } from "./lobby.ts";
import {
  KIND_LIST,
  KIND_STAT,
  KIND_READ,
  KIND_WRITE,
  PROTOCOL_VERSION,
  REQ_TIMEOUT_MS,
  newReqId,
} from "./protocol.ts";

const LIST_TTL_MS = 5000;
const STAT_TTL_MS = 5000;
const READ_CACHE_MAX = 32;

// reqId → { resolve, timer }
const pending = new Map();
// "${pubkey}|${path}" → { data, ts }
const listCache = new Map();
const statCache = new Map();
// LRU. Map preserves insertion order; we delete-and-set on hit.
const readCache = new Map();

let started = false;

export function start() {
  if (started) return;
  const actions = getActions();
  if (!actions) return;
  actions.recvResp((payload: { reqId: any; }) => {
    if (!payload || typeof payload !== "object") return;
    const entry = pending.get(payload.reqId);
    if (!entry) return; // late / unmatched
    clearTimeout(entry.timer);
    pending.delete(payload.reqId);
    entry.resolve(payload);
  });
  started = true;
}

export function stop() {
  for (const entry of pending.values()) {
    clearTimeout(entry.timer);
    entry.resolve({ ok: false, error: "ECANCELLED" });
  }
  pending.clear();
  listCache.clear();
  statCache.clear();
  readCache.clear();
  started = false;
}

export function evictForPubkey(pubkey: string) {
  const prefix = pubkey + "|";
  for (const k of Array.from(listCache.keys())) if (k.startsWith(prefix)) listCache.delete(k);
  for (const k of Array.from(statCache.keys())) if (k.startsWith(prefix)) statCache.delete(k);
  for (const k of Array.from(readCache.keys())) if (k.startsWith(prefix)) readCache.delete(k);
}

function sendAndWait(pubkey: any, body: { kind: string; path: any; payload?: any; }) {
  const peerId = findPeerByPubkey(pubkey);
  if (!peerId) return Promise.resolve({ ok: false, error: "EOFFLINE" });
  const actions = getActions();
  if (!actions) return Promise.resolve({ ok: false, error: "EOFFLINE" });

  const reqId = newReqId();
  const req = { ...body, v: PROTOCOL_VERSION, reqId };
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(reqId);
      resolve({ ok: false, error: "ETIMEDOUT" });
    }, REQ_TIMEOUT_MS);
    pending.set(reqId, { resolve, timer });
    try {
      actions.sendReq(req, peerId);
    } catch {
      clearTimeout(timer);
      pending.delete(reqId);
      resolve({ ok: false, error: "ESEND" });
    }
  });
}

// ── Public API ──────────────────────────────────────────────────────

export async function list(pubkey: string, remotePath: string) {
  const key = pubkey + "|" + remotePath;
  const hit = listCache.get(key);
  if (hit && Date.now() - hit.ts < LIST_TTL_MS) return hit.data;
  const resp = await sendAndWait(pubkey, { kind: KIND_LIST, path: remotePath });
  if (!resp.ok) throw makeErr(resp.error, remotePath);
  const data = Array.isArray(resp.data) ? resp.data : [];
  listCache.set(key, { data, ts: Date.now() });
  return data;
}

export async function stat(pubkey: string, remotePath: string) {
  const key = pubkey + "|" + remotePath;
  const hit = statCache.get(key);
  if (hit && Date.now() - hit.ts < STAT_TTL_MS) return hit.data;
  const resp = await sendAndWait(pubkey, { kind: KIND_STAT, path: remotePath });
  if (!resp.ok) {
    if (resp.error === "ENOENT") {
      statCache.set(key, { data: null, ts: Date.now() });
      return null;
    }
    throw makeErr(resp.error, remotePath);
  }
  statCache.set(key, { data: resp.data, ts: Date.now() });
  return resp.data;
}

export async function read(pubkey: string, remotePath: string) {
  const key = pubkey + "|" + remotePath;
  const hit = readCache.get(key);
  if (hit) {
    // LRU touch.
    readCache.delete(key);
    readCache.set(key, hit);
    return hit.data;
  }
  const resp = await sendAndWait(pubkey, { kind: KIND_READ, path: remotePath });
  if (!resp.ok) throw makeErr(resp.error, remotePath);
  readCache.set(key, { data: resp.data, ts: Date.now() });
  if (readCache.size > READ_CACHE_MAX) {
    const oldest = readCache.keys().next().value;
    readCache.delete(oldest);
  }
  return resp.data;
}

export async function write(pubkey: any, remotePath: string, record: { type: any; body: any; }) {
  const resp = await sendAndWait(pubkey, {
    kind: KIND_WRITE,
    path: remotePath,
    payload: record,
  });
  if (!resp.ok) throw makeErr(resp.error, remotePath);
  // Bust the parent listing so the new file shows up on the next refresh.
  const parent = remotePath.slice(0, remotePath.lastIndexOf("/")) || "/";
  invalidate(pubkey, parent);
  return resp.data;
}

// Bust local caches so the next call refetches. Used after a successful
// write so the new file becomes visible on the next list/stat.
export function invalidate(pubkey: string, remotePath: string) {
  const key = pubkey + "|" + remotePath;
  listCache.delete(key);
  statCache.delete(key);
  readCache.delete(key);
}

function makeErr(code: string, path: string) {
  const e = new Error((code || "EIO") + ": " + path);
  e.code = code || "EIO";
  return e;
}
