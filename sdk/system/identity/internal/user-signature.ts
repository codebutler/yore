// Signing as the user without holding the key. The desktop's own network
// programs (Beacon, Chirp) sign what they publish through here: the private
// key stays inside identity/internal/keys.ts, and a caller only ever sees
// signatures. This is internal until G6a gives programs a permission-gated
// "sign as the user" API; until then only ledgered first-party programs
// reach it (scripts/check-public-imports.ledger.json).

import { requireCurrent, signBytes, verifyBytes } from "./keys.ts";

/** BIP-340 Schnorr signature of `message` by the user's key (64 bytes).
 *  The identity must be loaded (the desktop loads it at boot). */
export function signAsUser(message: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  return signBytes(requireCurrent().nostrPrivKey, message);
}

/** Whether `sig` is `pubkeyHex`'s signature of `message`. */
export function verifySignature(
  pubkeyHex: string,
  message: Uint8Array,
  sig: Uint8Array,
): Promise<boolean> {
  return verifyBytes(pubkeyHex, message, sig);
}
