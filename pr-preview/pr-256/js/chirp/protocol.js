// Pure event protocol for Chirp — the signed, content-addressed envelope
// every post rides in. Keyed by the author's Ed25519 pubkey (the Nostr
// data model). No DOM, storage, or network imports → bun-testable leaf.
//
// An event's SIGNED fields are everything except `sig`. `id` is the
// SHA-256 of the canonical signed body, so it is stable and tamper-
// evident: change any signed field and both the id check and the
// signature check fail.

import { bytesToHex, hexToBytes } from "../identity.js";

export const ROOM = "cb-feed";
export const APP_ID = "cb-chirp";
export const PROTOCOL_VERSION = 1;

export const EVENT_KINDS = { POST: "post" };

const enc = new TextEncoder();

// Canonical JSON over the SIGNED fields (everything but `sig`), keys
// sorted so signer and verifier hash identical bytes.
export function canonicalize(event) {
  const signed = {};
  for (const k of Object.keys(event)) {
    if (k === "sig") continue;
    signed[k] = event[k];
  }
  return JSON.stringify(signed, Object.keys(signed).sort());
}

export async function eventId(event) {
  const bytes = enc.encode(canonicalize({ ...event, id: undefined }));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return bytesToHex(new Uint8Array(digest));
}

// Build a fully-formed event from its fields + the author's signing key.
// `fields` must include kind, author (pubkey hex), ts, and kind-specific
// body (e.g. text). Returns { v, id, kind, author, ts, ...body, sig }.
export async function makeEvent(fields, signingPrivateKey) {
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

const verifyKeyCache = new Map();
async function importVerifyKey(pubkeyHex) {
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
export async function verifyEvent(event) {
  try {
    if (!event || typeof event.sig !== "string" || typeof event.author !== "string") return false;
    if (event.id !== (await eventId(event))) return false;
    const { sig, ...signed } = event;
    const key = await importVerifyKey(event.author);
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      hexToBytes(sig),
      enc.encode(canonicalize(signed)),
    );
  } catch {
    return false;
  }
}
