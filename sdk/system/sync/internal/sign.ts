// Signed envelope helpers for hello / chg. Leaf-safe.

import { signBytes, verifyBytes } from "../../identity/internal/keys.ts";
import { bytesToHex, hexToBytes } from "../../../std/hex.ts";

const enc = new TextEncoder();

function canonical(obj: Record<string, unknown>): string {
  const keys = Object.keys(obj).sort();
  const subset: Record<string, unknown> = {};
  for (const k of keys) {
    if (k === "sig") continue;
    subset[k] = obj[k];
  }
  return JSON.stringify(subset);
}

export async function signPayload(
  payload: Record<string, unknown>,
  signingPrivateKey: Uint8Array,
): Promise<string> {
  const sig = await signBytes(signingPrivateKey, enc.encode(canonical(payload)));
  return bytesToHex(sig);
}

export async function verifyPayload(payload: {
  pubkey: string;
  sig: string;
  [key: string]: unknown;
}): Promise<boolean> {
  try {
    return await verifyBytes(
      payload.pubkey,
      enc.encode(canonical(payload)),
      hexToBytes(payload.sig),
    );
  } catch {
    return false;
  }
}
