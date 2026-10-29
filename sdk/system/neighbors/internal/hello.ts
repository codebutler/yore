// Authenticated net-fs/YoreNet roster announcements. The long-term machine
// key signs the ephemeral Trystero peer id so a participant cannot advertise
// another machine's pubkey, or replay that machine's hello from its own
// connection.

import { signSystem, verifySystem } from "../../identity/internal/system-signature.ts";
import { readLocalStorage } from "../../../platform/storage.ts";
import { HELLO_MAX_AGE_MS, HELLO_TAG, PROTOCOL_VERSION } from "./protocol.ts";

const PUBKEY_RE = /^[0-9a-f]{64}$/;
const SIG_RE = /^[0-9a-f]{128}$/;

export interface HelloBody {
  v: number;
  hostname: string;
  pubkey: string;
  peerId: string;
  ts: number;
}

export interface SignedHello extends HelloBody {
  sig: string;
}

export function helloFields(body: HelloBody): [number, string, string, string, number] {
  return [body.v, body.hostname, body.pubkey, body.peerId, body.ts];
}

export async function signHello(body: HelloBody): Promise<SignedHello> {
  return { ...body, sig: await signSystem(body.pubkey, HELLO_TAG, helloFields(body)) };
}

function dbg(reason: string, peerId: string): void {
  if (readLocalStorage("yore.neighbors.helloDebug") === "1")
    console.debug("[neighbors-hello]", reason, peerId);
}

export async function verifyHello(
  payload: unknown,
  transportPeerId: string,
  seen: Map<string, number>,
  now = Date.now(),
  warnedSkew?: Map<string, number>,
): Promise<SignedHello | null> {
  // Once a timestamp is outside the freshness window, retaining it cannot
  // reject any hello that the age check would accept. Bound both per-join maps.
  const cutoff = now - HELLO_MAX_AGE_MS;
  for (const [peerId, ts] of seen) if (ts < cutoff) seen.delete(peerId);
  if (warnedSkew)
    for (const [peerId, warnedAt] of warnedSkew) if (warnedAt < cutoff) warnedSkew.delete(peerId);
  const reject = (reason: string): null => {
    dbg(reason, transportPeerId);
    return null;
  };
  if (!payload || typeof payload !== "object") return reject("malformed");
  const p = payload as Partial<SignedHello>;
  if (p.v !== PROTOCOL_VERSION) return reject("version");
  if (typeof p.hostname !== "string" || p.hostname.length === 0) return reject("malformed");
  if (typeof p.pubkey !== "string" || !PUBKEY_RE.test(p.pubkey)) return reject("malformed");
  if (typeof p.peerId !== "string" || p.peerId !== transportPeerId)
    return reject("peer id mismatch");
  if (typeof p.ts !== "number" || !Number.isSafeInteger(p.ts)) return reject("malformed");
  if (typeof p.sig !== "string" || !SIG_RE.test(p.sig)) return reject("malformed");
  if (Math.abs(now - p.ts) > HELLO_MAX_AGE_MS) {
    if (warnedSkew && !warnedSkew.has(transportPeerId)) {
      warnedSkew.set(transportPeerId, now);
      console.warn("[neighbors] hello clock skew exceeds three minutes for peer", transportPeerId);
    }
    return reject("stale");
  }
  if (p.ts <= (seen.get(transportPeerId) ?? -Infinity)) return reject("replayed");

  const body: HelloBody = {
    v: p.v,
    hostname: p.hostname,
    pubkey: p.pubkey,
    peerId: p.peerId,
    ts: p.ts,
  };
  if (!(await verifySystem(body.pubkey, HELLO_TAG, helloFields(body), p.sig)))
    return reject("bad signature");
  if (p.ts <= (seen.get(transportPeerId) ?? -Infinity)) return reject("replayed");
  seen.set(transportPeerId, p.ts);
  return { ...body, sig: p.sig };
}
