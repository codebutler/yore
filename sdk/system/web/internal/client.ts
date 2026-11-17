// Net-web client. Sends `webReq` to a peer, awaits `webResp` correlated
// by reqId. Owns the pending-request map.
//
// Site metadata (info) is cached briefly so the sidebar feels live without
// hammering the network; page GETs are never cached — each navigation is a
// real request, so the host's hit counter ticks once per genuine view.

import { getActions, findPeerByPubkey } from "./lobby.ts";
import { getIdentitySync } from "../../neighbors/identity.ts";
import { YoreError } from "../../../std/errors.ts";
import { SELF } from "../../yorenet/internal/fabric.ts";
import {
  KIND_INFO,
  KIND_GET,
  KIND_HEAD,
  KIND_POST,
  PROTOCOL_VERSION,
  REQ_TIMEOUT_MS,
  newReqId,
  type WebReqBody,
  type WebResp,
  type WebRespPayload,
  type WebInfoData,
  type WebPageData,
} from "../protocol.ts";
import { signPost } from "../post-signature.ts";

const INFO_TTL_MS = 5000;

// reqId → { resolve, timer }
const pending = new Map<
  string,
  { resolve: (v: WebResp) => void; timer: ReturnType<typeof setTimeout> }
>();
// pubkey → { data, ts }
const infoCache = new Map<string, { data: WebInfoData; ts: number }>();

let started = false;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isWebRespData(value: unknown): value is WebInfoData | WebPageData {
  if (!isRecord(value)) return false;
  if (
    typeof value.hostname === "string" &&
    (typeof value.home === "string" || value.home === null) &&
    Array.isArray(value.pages)
  ) {
    return value.pages.every(
      (page) => isRecord(page) && typeof page.name === "string" && typeof page.path === "string",
    );
  }
  return (
    value.type === "webpage" &&
    typeof value.name === "string" &&
    typeof value.path === "string" &&
    typeof value.body === "string" &&
    typeof value.hostname === "string"
  );
}

function isWebRespPayload(value: unknown): value is WebRespPayload {
  if (typeof value !== "object" || value === null) return false;
  if (!("v" in value) || typeof value.v !== "number") return false;
  if (!("reqId" in value) || typeof value.reqId !== "string") return false;
  if (!("ok" in value) || typeof value.ok !== "boolean") return false;
  if (value.ok) return "data" in value && isWebRespData(value.data);
  return "error" in value && typeof value.error === "string";
}

export function start() {
  if (started) return;
  const actions = getActions();
  if (!actions) return;
  actions.recvResp((payload: unknown) => {
    if (!isWebRespPayload(payload)) return;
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

export function evictForPubkey(pubkey: string) {
  infoCache.delete(pubkey);
}

/**
 * Map an app pubkey to a Trystero send target.
 * Lobby / hello today; pubkey rendezvous may replace this later (yore6 plan M8).
 * Returns SELF for our own key, a peerId string when known, or null if offline.
 */
export function resolvePeer(pubkey: string): string | typeof SELF | null {
  const self = getIdentitySync();
  if (self && pubkey === self.pubkey) return SELF;
  return findPeerByPubkey(pubkey);
}

function sendAndWait(pubkey: string, body: WebReqBody): Promise<WebResp> {
  // A request addressed to our own pubkey routes to the network layer's
  // SELF target, which loops it back to our own host handler — the full
  // req→serve→resp path a peer would take, no special-case here.
  // resolvePeer is the swappable seam (lobby today; pubkey rendezvous later).
  const target = resolvePeer(pubkey);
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

export async function info(pubkey: string): Promise<WebInfoData> {
  const hit = infoCache.get(pubkey);
  if (hit && Date.now() - hit.ts < INFO_TTL_MS) return hit.data;
  const resp = await sendAndWait(pubkey, { kind: KIND_INFO });
  if (!resp.ok) throw new YoreError("Unable to load site information", resp.error || "EIO");
  // The wire protocol always answers a KIND_INFO request with WebInfoData —
  // WebRespData is a union because the two kinds share one wire response
  // shape, not because this call site's answer is ambiguous.
  const data = resp.data as WebInfoData;
  infoCache.set(pubkey, { data, ts: Date.now() });
  return data;
}

export async function get(
  pubkey: string,
  path: string,
  query: Record<string, string> | null,
): Promise<WebPageData> {
  const resp = await sendAndWait(pubkey, { kind: KIND_GET, path, query: query || {} });
  if (!resp.ok) throw new YoreError(`Unable to load ${path}`, resp.error || "EIO");
  return resp.data as WebPageData;
}

export async function post(
  pubkey: string,
  path: string,
  body: Record<string, string> | null,
  query: Record<string, string> = {},
): Promise<WebPageData> {
  const fields = body || {};
  const auth = await signPost(pubkey, path, query, fields);
  const resp = await sendAndWait(pubkey, { kind: KIND_POST, path, body: fields, query, auth });
  if (!resp.ok) throw new YoreError(`Unable to post to ${path}`, resp.error || "EIO");
  return resp.data as WebPageData;
}

export async function head(pubkey: string, path: string): Promise<WebPageData> {
  const resp = await sendAndWait(pubkey, { kind: KIND_HEAD, path });
  if (!resp.ok) throw new YoreError(`Unable to load ${path}`, resp.error || "EIO");
  return resp.data as WebPageData;
}
