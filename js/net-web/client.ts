// Net-web client. Sends `webReq` to a peer, awaits `webResp` correlated
// by reqId. Owns the pending-request map.
//
// Site metadata (info) is cached briefly so the sidebar feels live without
// hammering the network; page GETs are never cached — each navigation is a
// real request, so the host's hit counter ticks once per genuine view.

import { getActions, findPeerByPubkey } from "./lobby.ts";
import { getIdentitySync } from "../net-fs/identity.js";
import { SELF } from "../network/index.js";
import {
  KIND_INFO,
  KIND_GET,
  KIND_POST,
  PROTOCOL_VERSION,
  REQ_TIMEOUT_MS,
  newReqId,
} from "./protocol.ts";

const INFO_TTL_MS = 5000;

// Both arms carry the other's field as an optional-undefined so the
// loose jsconfig gate (strict:false, weaker union narrowing) can read
// resp.error / resp.data without a discriminant narrow.
type WebResp =
  | { ok: true; data: any; error?: undefined }
  | { ok: false; error: string; data?: undefined };
type WebRespPayload = WebResp & { reqId: string };

// reqId → { resolve, timer }
const pending = new Map<
  string,
  { resolve: (v: WebResp) => void; timer: ReturnType<typeof setTimeout> }
>();
// pubkey → { data, ts }
const infoCache = new Map();

let started = false;

export function start() {
  if (started) return;
  const actions = getActions();
  if (!actions) return;
  actions.recvResp((payload: WebRespPayload) => {
    if (!payload || typeof payload !== "object") return;
    const entry = pending.get(payload.reqId);
    if (!entry) return;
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
  infoCache.clear();
  started = false;
}

export function evictForPubkey(pubkey: any) {
  infoCache.delete(pubkey);
}

function sendAndWait(
  pubkey: any,
  body: { kind: string; path?: any; query?: any; body?: any },
): Promise<WebResp> {
  // A request addressed to our own pubkey routes to the network layer's
  // SELF target, which loops it back to our own host handler — the full
  // req→serve→resp path a peer would take, no special-case here.
  const self = getIdentitySync();
  const target = self && pubkey === self.pubkey ? SELF : findPeerByPubkey(pubkey);
  if (!target) return Promise.resolve({ ok: false, error: "EOFFLINE" });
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
      actions.sendReq(req, target);
    } catch {
      clearTimeout(timer);
      pending.delete(reqId);
      resolve({ ok: false, error: "ESEND" });
    }
  });
}

// ── Public API ──────────────────────────────────────────────────────

export async function info(pubkey: any) {
  const hit = infoCache.get(pubkey);
  if (hit && Date.now() - hit.ts < INFO_TTL_MS) return hit.data;
  const resp = await sendAndWait(pubkey, { kind: KIND_INFO });
  if (!resp.ok) throw makeErr(resp.error);
  infoCache.set(pubkey, { data: resp.data, ts: Date.now() });
  return resp.data;
}

export async function get(pubkey: any, path: any, query: any) {
  const resp = await sendAndWait(pubkey, { kind: KIND_GET, path, query: query || {} });
  if (!resp.ok) throw makeErr(resp.error);
  return resp.data;
}

export async function post(pubkey: any, path: any, body: any) {
  const resp = await sendAndWait(pubkey, { kind: KIND_POST, path, body: body || {} });
  if (!resp.ok) throw makeErr(resp.error);
  return resp.data;
}

function makeErr(code: string) {
  const e = new Error(code || "EIO");
  e.code = code || "EIO";
  return e;
}
