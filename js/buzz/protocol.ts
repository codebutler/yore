// Sign / verify message envelopes, and the ECDH-derived AES-GCM helpers
// used by encrypted invites and private rooms.
//
// Also the canonical home for Buzz's wire message shapes: the (unsigned)
// payload interfaces below are what net.ts's LobbyActions type and
// presence.ts's broadcast/receive functions build and consume. Buzz's
// protocol has many distinct message shapes (presence, im, ack, read,
// invite, warn, typing, plus the per-room ones rooms.ts owns), so `sign`
// and `verify` — the one shared signing primitive for all of them — are
// generic over the caller's payload type rather than one big enumerated
// union.

import type { Body } from "../apps/buzz/store.js";
import { bytesToHex, hexToBytes } from "../identity.js";

const enc = new TextEncoder();
const dec = new TextDecoder();

// Sign an arbitrary JSON-serializable payload. Returns a hex signature
// string. The payload is canonicalized via JSON.stringify with sorted
// keys so signer and verifier see the same bytes.
function canonical(payload: object): string {
  return JSON.stringify(payload, Object.keys(payload).sort());
}

export async function sign<T extends object>(
  payload: T,
  signingPrivateKey: CryptoKey,
): Promise<string> {
  const bytes = enc.encode(canonical(payload));
  const sig = await crypto.subtle.sign({ name: "Ed25519" }, signingPrivateKey, bytes);
  return bytesToHex(new Uint8Array(sig));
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

export async function verify<T extends object>(
  payload: T,
  sigHex: string,
  signerPubkeyHex: string,
): Promise<boolean> {
  try {
    const bytes = enc.encode(canonical(payload));
    const sig = hexToBytes(sigHex);
    const key = await importVerifyKey(signerPubkeyHex);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, sig, bytes);
  } catch {
    return false;
  }
}

// ── Wire message shapes ────────────────────────────────────────────────
// The (unsigned) fields of each lobby-action payload, before `sign()`
// appends `sig`. `Signed<T>` is the actual envelope shape sent over the
// wire (what net.ts's `sendX` actions accept and what `{ ...payload, sig
// }` at each call site produces).

export type Signed<T> = T & { sig: string };

export interface PresencePayload {
  pubkey: string;
  ecdhPubkey: string;
  screenName: string;
  status: string;
  awayMsg: string;
  profile: string;
  rooms: string[];
  nowPlaying: string;
  playingGame: string;
  ts: number;
}
export type PresenceEnvelope = Signed<PresencePayload>;

export interface ImPayload {
  msgId: string;
  body: Body;
  ts: number;
}
export type ImEnvelope = Signed<ImPayload>;

export interface AckPayload {
  msgId: string;
  ts: number;
}
export type AckEnvelope = Signed<AckPayload>;

export interface ReadPayload {
  msgIds: string[];
  ts: number;
}
export type ReadEnvelope = Signed<ReadPayload>;

export interface TypingPayload {
  ts: number;
}
export type TypingEnvelope = Signed<TypingPayload>;

export interface WarnPayload {
  targetPubkey: string;
  signerPubkey: string;
  ts: number;
}
export type WarnEnvelope = Signed<WarnPayload>;

// The invite envelope is itself an encrypted blob (see encryptForPeer/
// decryptFromPeer below) — `sig` covers the {iv, ciphertext} pair, not
// the plaintext invite fields.
export interface InvitePayload {
  iv: string;
  ciphertext: string;
}
export type InviteEnvelope = Signed<InvitePayload>;

// Plaintext fields of an invite, before ECDH encryption.
export interface InviteInner {
  roomSlug: string;
  fromName: string;
  password: string | null;
  ts: number;
}

// Derive an AES-GCM key from a shared secret + a context salt. Used by
// both ECDH (for invites) and PBKDF2 (for private-room passwords).
async function aesKeyFromBits(bits: BufferSource, contextSalt: string): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: enc.encode(contextSalt),
      info: enc.encode("cb-buzz-1"),
    },
    baseKey,
    { name: "AES-GCM", length: 128 },
    false,
    ["encrypt", "decrypt"],
  );
}

// ECDH between our X25519 private key and a peer's X25519 public key,
// turned into an AES-GCM 128 key.
const ecdhKeyCache = new Map<string, CryptoKey>();

async function deriveEcdhKey(
  ourPrivKey: CryptoKey,
  theirPubHex: string,
  contextSalt: string,
): Promise<CryptoKey> {
  const cacheKey = theirPubHex + ":" + contextSalt;
  const cached = ecdhKeyCache.get(cacheKey);
  if (cached) return cached;
  const theirPub = await crypto.subtle.importKey(
    "raw",
    hexToBytes(theirPubHex),
    { name: "X25519" },
    false,
    [],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "X25519", public: theirPub },
    ourPrivKey,
    256,
  );
  const key = await aesKeyFromBits(new Uint8Array(bits), contextSalt);
  ecdhKeyCache.set(cacheKey, key);
  return key;
}

export async function encryptForPeer(
  payload: InviteInner,
  ourEcdhPrivKey: CryptoKey,
  theirEcdhPubHex: string,
): Promise<InvitePayload> {
  const key = await deriveEcdhKey(ourEcdhPrivKey, theirEcdhPubHex, "invite");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    enc.encode(JSON.stringify(payload)),
  );
  return { iv: bytesToHex(iv), ciphertext: bytesToHex(new Uint8Array(ct)) };
}

// The decrypted result is peer-controlled plaintext (a malicious holder
// of a valid ECDH key could send anything shaped like JSON), so this
// returns `unknown` — callers narrow before trusting fields, same as
// index.ts's existing `!inner || !inner.roomSlug` guard.
export async function decryptFromPeer(
  envelope: InvitePayload,
  ourEcdhPrivKey: CryptoKey,
  theirEcdhPubHex: string,
): Promise<unknown> {
  const key = await deriveEcdhKey(ourEcdhPrivKey, theirEcdhPubHex, "invite");
  const iv = hexToBytes(envelope.iv);
  const ct = hexToBytes(envelope.ciphertext);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
  return JSON.parse(dec.decode(pt));
}

// Symmetric key from a password + slug. Used by private chat rooms.
const passwordKeyCache = new Map<string, CryptoKey>();

export async function passwordKey(password: string, slug: string): Promise<CryptoKey> {
  const cacheKey = password + ":" + slug;
  const cached = passwordKeyCache.get(cacheKey);
  if (cached) return cached;
  const baseKey = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, [
    "deriveKey",
  ]);
  const key = await crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: enc.encode("cb-buzz-room:" + slug),
      iterations: 100_000,
      hash: "SHA-256",
    },
    baseKey,
    { name: "AES-GCM", length: 128 },
    false,
    ["encrypt", "decrypt"],
  );
  passwordKeyCache.set(cacheKey, key);
  return key;
}

export async function encryptWithKey<T extends object>(
  payload: T,
  key: CryptoKey,
): Promise<InvitePayload> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    enc.encode(JSON.stringify(payload)),
  );
  return { iv: bytesToHex(iv), ciphertext: bytesToHex(new Uint8Array(ct)) };
}

// Same "peer-controlled plaintext" reasoning as decryptFromPeer above —
// callers narrow before trusting fields.
export async function decryptWithKey(envelope: InvitePayload, key: CryptoKey): Promise<unknown> {
  const iv = hexToBytes(envelope.iv);
  const ct = hexToBytes(envelope.ciphertext);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
  return JSON.parse(dec.decode(pt));
}

// Generate a v4-ish UUID without pulling in a dep. Good enough for msgIds.
export function newMsgId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = bytesToHex(b);
  return `${h.substr(0, 8)}-${h.substr(8, 4)}-${h.substr(12, 4)}-${h.substr(16, 4)}-${h.substr(20, 12)}`;
}
