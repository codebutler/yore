// Signed envelope helpers for hello / chg / device roster / write capabilities. Leaf-safe.

import { signBytes, verifyBytes } from "../../identity/internal/keys.ts";
import { bytesToHex, hexToBytes } from "../../../std/hex.ts";
import {
  canonicalBytes,
  CanonicalJsonError,
  type CanonicalValue,
} from "../../identity/internal/canonical.ts";

function signedBytes(obj: Record<string, unknown>): Uint8Array {
  const { sig: _sig, ...inner } = obj;
  return canonicalBytes(inner as CanonicalValue);
}

function writeCapabilityBytes(obj: Record<string, unknown>): Uint8Array {
  const { sig: _sig, writeSig: _writeSig, ...inner } = obj;
  return canonicalBytes(inner as CanonicalValue);
}

export async function signPayload(
  payload: Record<string, unknown>,
  signingPrivateKey: Uint8Array,
): Promise<string> {
  const sig = await signBytes(signingPrivateKey, signedBytes(payload));
  return bytesToHex(sig);
}

export async function verifyPayload(
  payload: { pubkey: string; sig: string; [key: string]: unknown },
  onReject?: (reason: "non-canonical" | "bad-sig") => void,
): Promise<boolean> {
  try {
    const ok = await verifyBytes(payload.pubkey, signedBytes(payload), hexToBytes(payload.sig));
    if (!ok) onReject?.("bad-sig");
    return ok;
  } catch (error) {
    onReject?.(error instanceof CanonicalJsonError ? "non-canonical" : "bad-sig");
    return false;
  }
}

/** Sign a payload with the share's write-capability private key (hex). */
export async function signWriteCapability(
  payload: Record<string, unknown>,
  writePrivateKeyHex: string,
): Promise<string> {
  const sig = await signBytes(hexToBytes(writePrivateKeyHex), writeCapabilityBytes(payload));
  return bytesToHex(sig);
}

/** Verify a payload's `writeSig` against the share's `writePubkey` (hex). */
export async function verifyWriteCapability(
  payload: { writeSig?: string; [key: string]: unknown },
  writePubkeyHex: string,
): Promise<boolean> {
  if (!payload.writeSig || !writePubkeyHex) return false;
  try {
    return await verifyBytes(
      writePubkeyHex,
      writeCapabilityBytes(payload),
      hexToBytes(payload.writeSig),
    );
  } catch {
    return false;
  }
}
