// Net-web client. Sends `webReq` to a peer, awaits `webResp` correlated
// by reqId. Owns the pending-request map.
//
// Site metadata (info) is cached briefly so the sidebar feels live without
// hammering the network; page GETs are never cached — each navigation is a
// real request, so the host's hit counter ticks once per genuine view.

import { getActions, isHosting, type NetWebActions } from "./lobby.ts";
import { getIdentitySync } from "../../neighbors/identity.ts";
import { YoreError } from "../../../std/errors.ts";
import { SELF } from "../../yorenet/internal/fabric.ts";
import {
  dialRendezvous,
  getVerifiedRendezvousPeer,
  onRendezvousResponse,
  whyNotProven,
  stopRendezvousClients,
  type ResponseListener,
  type VerifiedRendezvousTarget,
} from "./rendezvous.ts";
import { serveLocal } from "./host.ts";
import {
  KIND_INFO,
  KIND_GET,
  KIND_HEAD,
  KIND_POST,
  PROTOCOL_VERSION,
  PAGE_FAILED,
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

// By reqId.
const pending = new Map<
  string,
  {
    /** The key of the site asked, the only one that answers, or this computer. */
    from: string | typeof SELF;
    resolve: (v: WebResp) => void;
    timer: ReturnType<typeof setTimeout>;
  }
>();
// pubkey → { data, ts }
const infoCache = new Map<string, { data: WebInfoData; ts: number }>();

let started = false;
let offRendezvousResp: (() => void) | null = null;

/** Optional test override for pubkey rendezvous dialing/lookup. */
export interface RendezvousResolverOverride {
  getVerified(pubkey: string): VerifiedRendezvousTarget | null;
  dial(pubkey: string): Promise<VerifiedRendezvousTarget | null>;
  onResponse?(fn: ResponseListener): () => void;
}
let rendezvousOverride: RendezvousResolverOverride | null = null;

/** Test seam: inject a deterministic pubkey rendezvous resolver. */
export function setRendezvousResolverForTests(override: RendezvousResolverOverride | null): void {
  rendezvousOverride = override;
}

function handleIncomingResp(payload: unknown, from: string | typeof SELF): void {
  if (!isWebRespPayload(payload)) return;
  const entry = pending.get(payload.reqId);
  if (entry?.from !== from) return;
  clearTimeout(entry.timer);
  pending.delete(payload.reqId);
  entry.resolve(payload);
}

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
  if (actions) {
    // Only this computer's own requests go this way.
    actions.recvResp((payload, peerId) => {
      if (peerId === SELF) handleIncomingResp(payload, SELF);
    });
  }
  offRendezvousResp = rendezvousOverride?.onResponse
    ? rendezvousOverride.onResponse(handleIncomingResp)
    : onRendezvousResponse(handleIncomingResp);
  started = true;
}

export function stop() {
  for (const entry of pending.values()) {
    clearTimeout(entry.timer);
    entry.resolve({ ok: false, error: "ECANCELLED" });
  }
  pending.clear();
  infoCache.clear();
  offRendezvousResp?.();
  offRendezvousResp = null;
  stopRendezvousClients();
  started = false;
}

export function evictForPubkey(pubkey: string) {
  infoCache.delete(pubkey);
}

/**
 * Map an app pubkey to a Trystero send target (synchronous fast path).
 * Returns SELF for our own key, the peer that has proven the key in the key's
 * own room (M8.3), or null if not yet connected. The discovery lobby only lists
 * sites: nothing is sent to a peer because of what it announced there.
 */
export function resolvePeer(pubkey: string): string | typeof SELF | null {
  const self = getIdentitySync();
  if (self && pubkey === self.pubkey) return SELF;
  const rv = rendezvousOverride
    ? rendezvousOverride.getVerified(pubkey)
    : getVerifiedRendezvousPeer(pubkey);
  return rv?.peerId ?? null;
}

async function resolvePeerChannel(
  pubkey: string,
): Promise<{ target: string | typeof SELF; actions: NetWebActions } | null> {
  const self = getIdentitySync();
  if (self && pubkey === self.pubkey) {
    const lobbyActions = getActions();
    if (lobbyActions) return { target: SELF, actions: lobbyActions };
    return null;
  }

  // Prefer already-verified pubkey rendezvous channel.
  const cachedRv = rendezvousOverride
    ? rendezvousOverride.getVerified(pubkey)
    : getVerifiedRendezvousPeer(pubkey);
  if (cachedRv) return { target: cachedRv.peerId, actions: cachedRv.actions };

  // Dial the per-pubkey rendezvous room (Hyperswarm-style), which every host
  // joins. Nobody there after a few seconds: the site cannot be reached.
  const dialedRv = rendezvousOverride
    ? await rendezvousOverride.dial(pubkey)
    : await dialRendezvous(pubkey);
  return dialedRv && { target: dialedRv.peerId, actions: dialedRv.actions };
}

/** The error of a page that did not come. A site's owner reads why its page
 *  could not be made; what another says about that is not asked for. */
function pageError(what: string, pubkey: string, resp: WebResp & { ok: false }): YoreError {
  if (resp.error !== "ERENDER") return new YoreError(what, resp.error || "EIO");
  const mine = pubkey === getIdentitySync()?.pubkey;
  return new YoreError(
    mine && resp.why ? `The script in this page did not run. ${resp.why}.` : PAGE_FAILED,
    resp.error,
  );
}

async function sendAndWait(pubkey: string, body: WebReqBody): Promise<WebResp> {
  // Ensure rendezvous response dispatch is armed even if start() ran without lobby.
  if (!offRendezvousResp) {
    offRendezvousResp = rendezvousOverride?.onResponse
      ? rendezvousOverride.onResponse(handleIncomingResp)
      : onRendezvousResponse(handleIncomingResp);
  }

  const reqId = newReqId();
  const req = { ...body, v: PROTOCOL_VERSION, reqId };

  // Own-pubkey requests work via lobby SELF loopback where the site is served,
  // or direct in-process serveLocal where it is not (no lobby, or a program
  // that only browses).
  const self = getIdentitySync();
  if (self && pubkey === self.pubkey && !(getActions() && isHosting())) {
    return serveLocal(req);
  }

  const channel = await resolvePeerChannel(pubkey);
  if (!channel) {
    const why = rendezvousOverride ? null : whyNotProven(pubkey);
    return { ok: false, error: why ? { old: "EOLD", failed: "EUNPROVEN" }[why] : "EOFFLINE" };
  }

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(reqId);
      resolve({ ok: false, error: "ETIMEDOUT" });
    }, REQ_TIMEOUT_MS);
    const from = channel.target === SELF ? SELF : pubkey.trim().toLowerCase();
    pending.set(reqId, { from, resolve, timer });
    try {
      channel.actions.sendReq(req, channel.target);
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
  if (!resp.ok) throw pageError(`Unable to load ${path}`, pubkey, resp);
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
  if (!resp.ok) throw pageError(`Unable to post to ${path}`, pubkey, resp);
  return resp.data as WebPageData;
}

export async function head(pubkey: string, path: string): Promise<WebPageData> {
  const resp = await sendAndWait(pubkey, { kind: KIND_HEAD, path });
  if (!resp.ok) throw pageError(`Unable to load ${path}`, pubkey, resp);
  return resp.data as WebPageData;
}
