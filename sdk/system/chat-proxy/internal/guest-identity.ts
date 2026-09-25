// guest-identity.ts — ephemeral Buzz identities for IRC/OSCAR proxy sessions.
// Each TCP connection mints a throwaway secp keypair; screen name comes from
// the guest's NICK / AIM screen name. Not persisted.

import { generateKeypair } from "../../../sdk/system/identity.ts";
import { bytesToHex, hexToBytes } from "../../../sdk/std/hex.ts";

export interface GuestIdentity {
  signingPubkey: string;
  ecdhPubkey: string;
  signingPrivateKey: Uint8Array<ArrayBuffer>;
  screenName: string;
  status: string;
  awayMsg: string;
  rooms: string[];
}

/** Mint a fresh identity for one proxy connection. */
export function mintGuestIdentity(screenName: string): GuestIdentity {
  const kp = generateKeypair();
  return {
    signingPubkey: kp.nostrPubkey,
    ecdhPubkey: kp.nostrPubkey,
    signingPrivateKey: kp.nostrPrivKey,
    screenName: String(screenName || "guest").trim() || "guest",
    status: "available",
    awayMsg: "",
    rooms: [],
  };
}

/** Serialize for OSCAR auth→BOS cookie handoff (same tab, short TTL). */
export function serializeGuestIdentity(id: GuestIdentity): {
  privHex: string;
  pubkey: string;
  screenName: string;
} {
  return {
    privHex: bytesToHex(id.signingPrivateKey),
    pubkey: id.signingPubkey,
    screenName: id.screenName,
  };
}

export function restoreGuestIdentity(rec: {
  privHex: string;
  pubkey: string;
  screenName: string;
}): GuestIdentity | null {
  if (!rec?.privHex || !rec?.pubkey) return null;
  try {
    const priv = hexToBytes(rec.privHex);
    if (priv.byteLength !== 32) return null;
    return {
      signingPubkey: rec.pubkey,
      ecdhPubkey: rec.pubkey,
      signingPrivateKey: priv,
      screenName: rec.screenName || "guest",
      status: "available",
      awayMsg: "",
      rooms: [],
    };
  } catch {
    return null;
  }
}
