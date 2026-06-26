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

// kind "post" body: { text, replyTo?, media? }
//   media?: { hash, mime, w?, h? } — an attached image, video, or audio clip
//   (discriminated by `mime`; w/h carried for images, omitted for A/V). The
//   bytes are NOT in the event (Trystero size limits); only this content-
//   addressed reference is signed. Recipients fetch bytes via
//   net.requestMedia(author, hash).
export const EVENT_KINDS = { POST: "post", REPOST: "repost", LIKE: "like" };

const enc = new TextEncoder();

// Deterministic JSON: object keys sorted at EVERY depth, `undefined`
// dropped, arrays preserved in order. Unlike a JSON array-replacer (which
// filters nested keys too), this keeps nested objects like `media` intact.
function canonicalJSON(value) {
  if (Array.isArray(value)) return "[" + value.map(canonicalJSON).join(",") + "]";
  if (value && typeof value === "object") {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJSON(value[k])).join(",") + "}";
  }
  return JSON.stringify(value);
}

// Canonical JSON over the SIGNED fields (everything but `sig`).
export function canonicalize(event) {
  const signed = {};
  for (const k of Object.keys(event)) {
    if (k === "sig") continue;
    signed[k] = event[k];
  }
  return canonicalJSON(signed);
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

// A mention/hashtag token: the sigil, then 1–32 word chars, not preceded
// by a word char (so emails like a@b don't match). Returns lowercased
// unique values in first-seen order.
function parseTokens(text, sigil) {
  if (typeof text !== "string") return [];
  const re = new RegExp(`(^|[^\\w])\\${sigil}([A-Za-z0-9_]{1,32})`, "g");
  const out = [];
  const seen = new Set();
  let m;
  while ((m = re.exec(text)) !== null) {
    const tok = m[2].toLowerCase();
    if (!seen.has(tok)) {
      seen.add(tok);
      out.push(tok);
    }
  }
  return out;
}

export function parseMentions(text) {
  return parseTokens(text, "@");
}

export function parseHashtags(text) {
  return parseTokens(text, "#");
}
