// Invite crypto + internal-URL minting/parsing. Leaf module: WebCrypto +
// URL/btoa/atob globals + identity Schnorr helpers only — no DOM, no
// transport, no storage import, so it loads headless under `bun test`.
//
//   const secret = randomSecret();                       // host
//   const roomId = await roomIdForSecret(secret);
//   const url = buildJoinUrl({ scheme:'paint', secret, hostPubkey });
//   …peer side…
//   const p = parseJoinParams(new URL(url));             // { secret, hostPubkey }
//
// The secret is the capability (also the Trystero room password); the
// host pubkey anchors host verification (signRoomNonce / verifyRoomNonce).

import { signSystem, verifySystem } from "../../system/identity/internal/system-signature.ts";
import { bytesToHex, hexToBytes } from "../../std/hex.ts";

export const CHALLENGE_TAG = "yore-link-host-challenge-v1";

const enc = new TextEncoder();

function b64url(bytes: Uint8Array<ArrayBuffer>) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomSecret() {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}

export function randomNonce() {
  return b64url(crypto.getRandomValues(new Uint8Array(16)));
}

// Public, one-way room id. Relays see only this hash; the secret stays in the link.
export async function roomIdForSecret(secret: string) {
  const hash = await crypto.subtle.digest("SHA-256", enc.encode("yore-room|" + secret));
  return b64url(new Uint8Array(hash));
}

// `scheme` is the app's registry id (e.g. 'text', 'paint').
export function buildJoinUrl({
  scheme,
  secret,
  hostPubkey,
}: {
  scheme: string;
  secret: string;
  hostPubkey: string;
}) {
  const qs = new URLSearchParams({ s: secret, k: hostPubkey }).toString();
  return `${scheme}:join?${qs}`;
}

// `url` is the URL object url-schemes hands to openUrl(url, parsed).
export function parseJoinParams(url: URL | null | undefined) {
  if (!url || url.pathname !== "join") return null;
  const secret = url.searchParams.get("s");
  const hostPubkey = url.searchParams.get("k");
  if (!secret || !hostPubkey) return null;
  return { secret, hostPubkey };
}

export function validChallengeNonce(nonce: unknown): nonce is string {
  return typeof nonce === "string" && /^[A-Za-z0-9_-]{22}$/.test(nonce);
}

// Host side: sign a domain-separated challenge with the desktop identity.
export async function signRoomNonce(hostPubkey: string, roomId: string, nonce: string) {
  return hexToBytes(await signSystem(hostPubkey, CHALLENGE_TAG, [roomId, nonce]));
}

// Peer side: verify a host's signature against the pubkey (hex) from the link.
export async function verifyRoomNonce(
  hostPubkeyHex: string,
  roomId: string,
  nonce: string,
  sig: BufferSource,
) {
  try {
    const sigBytes = sig instanceof Uint8Array ? sig : new Uint8Array(sig as ArrayBuffer);
    return await verifySystem(hostPubkeyHex, CHALLENGE_TAG, [roomId, nonce], bytesToHex(sigBytes));
  } catch (e) {
    console.warn("[invite] verifyRoomNonce failed:", e);
    return false;
  }
}
