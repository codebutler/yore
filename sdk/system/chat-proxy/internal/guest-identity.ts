// guest-identity.ts — ephemeral Buzz identities for IRC/OSCAR proxy sessions.
// Each TCP connection mints a throwaway secp keypair; screen name comes from
// the guest's NICK / AIM screen name. Not persisted.

import { generateKeypair } from "../../identity/internal/keys.ts";
import { bytesToHex, hexToBytes } from "../../../std/hex.ts";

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
    screenName: (screenName || "guest").trim() || "guest",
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

export function restoreGuestIdentity(rec: unknown): GuestIdentity | null {
  if (
    !rec ||
    typeof rec !== "object" ||
    !("privHex" in rec) ||
    typeof rec.privHex !== "string" ||
    !rec.privHex ||
    !("pubkey" in rec) ||
    typeof rec.pubkey !== "string" ||
    !rec.pubkey
  )
    return null;
  try {
    const priv = hexToBytes(rec.privHex);
    if (priv.byteLength !== 32) return null;
    return {
      signingPubkey: rec.pubkey,
      ecdhPubkey: rec.pubkey,
      signingPrivateKey: priv,
      screenName:
        "screenName" in rec && typeof rec.screenName === "string" && rec.screenName
          ? rec.screenName
          : "guest",
      status: "available",
      awayMsg: "",
      rooms: [],
    };
  } catch {
    return null;
  }
}
