// Pure event protocol for Chirp — the signed, content-addressed envelope
// every post rides in. Keyed by the author's Ed25519 pubkey (the Nostr
// data model). No DOM, storage, or network imports → bun-testable leaf.
//
// An event's SIGNED fields are everything except `sig`. `id` is the
// SHA-256 of the canonical signed body, so it is stable and tamper-
// evident: change any signed field and both the id check and the
// signature check fail.

import { ChirpEvent } from "../apps/chirp/store.js";
import { bytesToHex, hexToBytes } from "../identity.ts";

export const ROOM = "cb-feed";
export const APP_ID = "cb-chirp";
export const PROTOCOL_VERSION = 1;

// kind "post" body: { text, replyTo?, media? }
//   media?: { hash, mime, w?, h? } — an attached image, video, or audio clip
//   (discriminated by `mime`; w/h carried for images, omitted for A/V). The
//   bytes are NOT in the event (Trystero size limits); only this content-
//   addressed reference is signed. Recipients fetch bytes via
//   net.requestMedia(author, hash).
//
// kind "profile" body: { name?, bio?, links?, avatar? } — an author's
//   self-published metadata (Nostr kind-0 style). `avatar` is the same
//   content-addressed media ref as a post's image; its bytes ride the same
//   net.requestMedia path. Latest-wins by `ts` per author; flows through the
//   ordinary evt/ingest/relay/backfill plumbing so profiles propagate and
//   survive their author going offline. Run sanitizeProfile() before signing
//   AND on receipt — the caps below bound what a peer can make us store/render.
export const EVENT_KINDS = { POST: "post", REPOST: "repost", LIKE: "like", PROFILE: "profile" };

// Profile field caps (applied by sanitizeProfile, both on publish and ingest).
export const PROFILE_LIMITS = { name: 40, bio: 200, link: 200, links: 4 };

const enc = new TextEncoder();

// Deterministic JSON: object keys sorted at EVERY depth, `undefined`
// dropped, arrays preserved in order. Unlike a JSON array-replacer (which
// filters nested keys too), this keeps nested objects like `media` intact.
function canonicalJSON(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonicalJSON).join(",") + "]";
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort();
    return (
      "{" + keys.map((k): string => JSON.stringify(k) + ":" + canonicalJSON(obj[k])).join(",") + "}"
    );
  }
  return JSON.stringify(value);
}

// Canonical JSON over the SIGNED fields (everything but `sig`). Accepts any
// event-shaped record — a fresh event under construction (no id/sig yet), a
// fully-formed one, or a signed-fields-only slice — so it's typed as the
// loosest honest shape rather than re-declaring each caller's event fields.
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
// body (e.g. text). Returns { v, id, kind, author, ts, ...body, sig }.
export async function makeEvent(
  fields: {
    kind: string;
    author: string;
    ts: number;
    text?: string;
    replyTo?: string;
    target?: string;
    comment?: string;
    media?: { hash: string; mime: string; w: number; h: number };
  },
  signingPrivateKey: CryptoKey,
) {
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
export async function verifyEvent(event: Record<string, unknown>) {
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
function parseTokens(text: string, sigil: string) {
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

export function parseMentions(text: string) {
  return parseTokens(text, "@");
}

export function parseHashtags(text: string) {
  return parseTokens(text, "#");
}

// True iff `event` is a top-level post that matches the search `query`. A query
// beginning with `#` matches the post's hashtags exactly (so `#go` does NOT
// match `#golang`); any other query is a case-insensitive substring match
// against the post text. Replies and non-post kinds never match (search is for
// discovering posts, not threads). Pure → bun-testable, reused by the relay
// store query and the in-app local search.
export function matchesQuery(event: ChirpEvent, query: string) {
  if (!event || event.kind !== EVENT_KINDS.POST || event.replyTo) return false;
  const q = String(query || "")
    .trim()
    .toLowerCase();
  if (!q) return false;
  if (q.startsWith("#")) {
    const tag = q.slice(1);
    return tag.length > 0 && parseHashtags(event.text || "").includes(tag);
  }
  return String(event.text || "")
    .toLowerCase()
    .includes(q);
}

// Clamp a raw profile object to the signed-and-stored shape. Pure: same input
// → same output, no DOM/network. Drops empties so an absent field isn't an
// empty string in the canonical JSON. `links` keeps only http(s) URLs (the
// only schemes we'll render as clickable), trimmed, deduped, capped. `avatar`
// is passed through only when it's a well-formed media ref ({ hash, mime }).
export interface SanitizedProfile {
  name?: string;
  bio?: string;
  links?: string[];
  avatar?: { hash: string; mime: string; w?: number; h?: number };
}

export function sanitizeProfile(raw: string | object): SanitizedProfile {
  const out: SanitizedProfile = {};
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Record<string, unknown>;
  const name = typeof r.name === "string" ? r.name.trim().slice(0, PROFILE_LIMITS.name) : "";
  if (name) out.name = name;
  const bio = typeof r.bio === "string" ? r.bio.trim().slice(0, PROFILE_LIMITS.bio) : "";
  if (bio) out.bio = bio;
  if (Array.isArray(r.links)) {
    const seen = new Set();
    const links: string[] = [];
    for (const l of r.links) {
      if (typeof l !== "string") continue;
      const url = l.trim().slice(0, PROFILE_LIMITS.link);
      if (!/^https?:\/\/\S+$/i.test(url)) continue;
      const key = url.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      links.push(url);
      if (links.length >= PROFILE_LIMITS.links) break;
    }
    if (links.length) out.links = links;
  }
  const a = r.avatar as Record<string, unknown> | undefined;
  if (
    a &&
    typeof a === "object" &&
    typeof a.hash === "string" &&
    /^[0-9a-f]{64}$/.test(a.hash) &&
    typeof a.mime === "string"
  ) {
    out.avatar = { hash: a.hash, mime: a.mime };
    if (typeof a.w === "number") out.avatar.w = a.w;
    if (typeof a.h === "number") out.avatar.h = a.h;
  }
  return out;
}
