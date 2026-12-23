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
// host pubkey is the key the host has to prove (doc.ts). signRoomNonce answers
// guests of earlier versions, which check it with verifyRoomNonce.

import { signSystem, verifySystem } from "../../system/identity/internal/system-signature.ts";
import { bytesToHex, hexToBytes } from "../../std/hex.ts";
export {
  randomSecret,
  randomNonce,
  roomIdForSecret,
  buildJoinUrl,
  parseJoinParams,
  validChallengeNonce,
} from "../../system/invite.ts";

export const CHALLENGE_TAG = "yore-link-host-challenge-v1";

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
