// Pure event protocol for Beacon — the signed, content-addressed
// envelope every feed post rides in. A "feed" is simply an author's
// Ed25519 pubkey; subscribing means following that pubkey. No DOM,
// storage, or network imports → bun-testable leaf.
//
// An event's SIGNED fields are everything except `sig`. `id` is the
// SHA-256 of the canonical signed body, so it is stable and tamper-
// evident: change any signed field and both the id check and the
// signature check fail.

import { bytesToHex, hexToBytes } from "../identity.ts";

export const ROOM = "cb-beacon";
export const APP_ID = "cb-beacon";
export const PROTOCOL_VERSION = 1;

// kind "post" body: { title, body } — body is Markdown source. Posts are
// authored to your own feed (author === your pubkey) and broadcast to
// online followers; offline followers backfill via net.feedReq.
export const EVENT_KINDS = { POST: "post" };

const enc = new TextEncoder();

// A beacon event as it appears on the wire, fully signed.
export interface BeaconEvent {
  v: number;
  id: string;
  kind: string;
  author: string;
  ts: number;
  title: string;
  body: string;
  sig: string;
}

// Deterministic JSON: object keys sorted at EVERY depth, `undefined`
// dropped, arrays preserved in order.
function canonicalJSON(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonicalJSON).join(",") + "]";
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort();
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJSON(obj[k])).join(",") + "}";
  }
  return JSON.stringify(value);
}

// Canonical JSON over the SIGNED fields (everything but `sig`).
export function canonicalize(event: Record<string, unknown>): string {
  const signed: Record<string, unknown> = {};
  for (const k of Object.keys(event)) {
    if (k === "sig") continue;
    signed[k] = event[k];
  }
  return canonicalJSON(signed);
}

export async function eventId(event: Record<string, unknown>): Promise<string> {
  const bytes = enc.encode(canonicalize({ ...event, id: undefined }));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return bytesToHex(new Uint8Array(digest));
}

// Build a fully-formed event from its fields + the author's signing key.
// `fields` must include kind, author (pubkey hex), ts, and kind-specific
// body (title + body). Returns { v, id, kind, author, ts, ...body, sig }.
export async function makeEvent(
  fields: { kind: string; author: string; ts: number; title: string; body: string },
  signingPrivateKey: CryptoKey,
): Promise<BeaconEvent> {
  const base = { v: PROTOCOL_VERSION, ...fields };
  const id = await eventId(base);
  const withId = { ...base, id };
  const sigBytes = await crypto.subtle.sign(
    { name: "Ed25519" },
    signingPrivateKey,
    enc.encode(canonicalize(withId)),
  );
  return { ...withId, sig: bytesToHex(new Uint8Array(sigBytes)) };
}

const verifyKeyCache = new Map<string, CryptoKey>();
async function importVerifyKey(pubkeyHex: string): Promise<CryptoKey> {
  let key = verifyKeyCache.get(pubkeyHex);
  if (key) return key;
  key = await crypto.subtle.importKey("raw", hexToBytes(pubkeyHex), { name: "Ed25519" }, true, [
    "verify",
  ]);
  verifyKeyCache.set(pubkeyHex, key);
  return key;
}

// True iff `id` matches the canonical body AND `sig` is a valid Ed25519
// signature by `author` over the canonical signed body.
export async function verifyEvent(event: unknown): Promise<boolean> {
  try {
    if (!event || typeof event !== "object") return false;
    const e = event as Record<string, unknown>;
    if (typeof e.sig !== "string" || typeof e.author !== "string") return false;
    if (e.kind !== EVENT_KINDS.POST) return false;
    if (typeof e.title !== "string" || typeof e.body !== "string") return false;
    if (e.id !== (await eventId(e))) return false;
    const { sig, ...signed } = e;
    const key = await importVerifyKey(e.author);
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      hexToBytes(sig as string),
      enc.encode(canonicalize(signed)),
    );
  } catch {
    return false;
  }
}
