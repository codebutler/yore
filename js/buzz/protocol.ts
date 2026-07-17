// Sign / verify message envelopes, and the ECDH-derived AES-GCM helpers
// used by encrypted invites and private rooms.

import { Body } from "../apps/buzz/store.js";
import { bytesToHex, hexToBytes } from "../identity.js";

const enc = new TextEncoder();
const dec = new TextDecoder();

// Sign an arbitrary payload (any JSON-serializable value). Returns a hex
// signature string. The payload is canonicalized via JSON.stringify with
// sorted keys so signer and verifier see the same bytes.
function canonical(payload: {}) {
  return JSON.stringify(payload, Object.keys(payload).sort());
}

export async function sign(
  payload: {
    pubkey?: any;
    screenName?: any;
    ts?: number;
    leaving?: true;
    sinceTs?: any;
    requesterPubkey?: any;
    founderPubkey?: any;
    ops?: any[];
    createdTs?: number;
    msgId?: any;
    fromPubkey?: any;
    body?: { text: any } | Body | { text: string };
    text?: string;
    setterPubkey?: any;
    targetPubkey?: string;
    reason?: string;
    signerPubkey?: any;
    msgIds?: string[];
    iv?: string;
    ciphertext?: string;
    ecdhPubkey?: any;
    status?: string;
    awayMsg?: string;
    profile?: any;
    rooms?: string | any[];
    nowPlaying?: string;
    playingGame?: string;
  },
  signingPrivateKey: CryptoKey,
) {
  const bytes = enc.encode(canonical(payload));
  const sig = await crypto.subtle.sign({ name: "Ed25519" }, signingPrivateKey, bytes);
  return bytesToHex(new Uint8Array(sig));
}

const verifyKeyCache = new Map();

async function importVerifyKey(pubkeyHex: any) {
  let key = verifyKeyCache.get(pubkeyHex);
  if (key) return key;
  key = await crypto.subtle.importKey("raw", hexToBytes(pubkeyHex), { name: "Ed25519" }, true, [
    "verify",
  ]);
  verifyKeyCache.set(pubkeyHex, key);
  return key;
}

export async function verify(
  payload: { [x: string]: any; pubkey?: any },
  sigHex: any,
  signerPubkeyHex: any,
) {
  try {
    const bytes = enc.encode(canonical(payload));
    const sig = hexToBytes(sigHex);
    const key = await importVerifyKey(signerPubkeyHex);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, sig, bytes);
  } catch {
    return false;
  }
}

// Derive an AES-GCM key from a shared secret + a context salt. Used by
// both ECDH (for invites) and PBKDF2 (for private-room passwords).
async function aesKeyFromBits(bits: BufferSource, contextSalt: string) {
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
const ecdhKeyCache = new Map();

async function deriveEcdhKey(ourPrivKey: CryptoKey, theirPubHex: string, contextSalt: string) {
  const cacheKey = theirPubHex + ":" + contextSalt;
  if (ecdhKeyCache.has(cacheKey)) return ecdhKeyCache.get(cacheKey);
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
  payload: { roomSlug: string; fromName: any; password: string | null; ts: number },
  ourEcdhPrivKey: any,
  theirEcdhPubHex: any,
) {
  const key = await deriveEcdhKey(ourEcdhPrivKey, theirEcdhPubHex, "invite");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    enc.encode(JSON.stringify(payload)),
  );
  return { iv: bytesToHex(iv), ciphertext: bytesToHex(new Uint8Array(ct)) };
}

export async function decryptFromPeer(
  envelope: { iv: any; ciphertext: any },
  ourEcdhPrivKey: any,
  theirEcdhPubHex: any,
) {
  const key = await deriveEcdhKey(ourEcdhPrivKey, theirEcdhPubHex, "invite");
  const iv = hexToBytes(envelope.iv);
  const ct = hexToBytes(envelope.ciphertext);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
  return JSON.parse(dec.decode(pt));
}

// Symmetric key from a password + slug. Used by private chat rooms.
const passwordKeyCache = new Map();

export async function passwordKey(password: string, slug: string) {
  const cacheKey = password + ":" + slug;
  if (passwordKeyCache.has(cacheKey)) return passwordKeyCache.get(cacheKey);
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

export async function encryptWithKey(
  payload: { msgId: string; ts: number; fromPubkey: any; screenName: any; body: { text: any } },
  key: CryptoKey,
) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    enc.encode(JSON.stringify(payload)),
  );
  return { iv: bytesToHex(iv), ciphertext: bytesToHex(new Uint8Array(ct)) };
}

export async function decryptWithKey(envelope: { iv: any; ciphertext: any }, key: CryptoKey) {
  const iv = hexToBytes(envelope.iv);
  const ct = hexToBytes(envelope.ciphertext);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
  return JSON.parse(dec.decode(pt));
}

// Generate a v4-ish UUID without pulling in a dep. Good enough for msgIds.
export function newMsgId() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = bytesToHex(b);
  return `${h.substr(0, 8)}-${h.substr(8, 4)}-${h.substr(12, 4)}-${h.substr(16, 4)}-${h.substr(20, 12)}`;
}
