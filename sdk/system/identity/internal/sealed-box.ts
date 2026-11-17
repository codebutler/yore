import { bytesToHex, hexToBytes } from "../../../std/hex.ts";
import { ecdhSharedSecret, generateKeypair, requireCurrent } from "./keys.ts";
import { schnorr } from "../../../../vendor/noble-secp/noble-secp.mjs";

export interface SealedBox {
  readonly epk: string;
  readonly iv: string;
  readonly ct: string;
}

export class SealError extends Error {
  readonly debugCause?: string;

  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "SealError";
    if (cause instanceof Error) this.debugCause = `${cause.name}: ${cause.message}`;
    // Preserve diagnostic coercion for non-Error rejection reasons.
    // oxlint-disable-next-line typescript/no-base-to-string
    else if (cause !== undefined) this.debugCause = String(cause);
  }
}

const enc = new TextEncoder();
const PUBKEY = /^[0-9a-f]{64}$/;
const IV = /^[0-9a-f]{24}$/;
const B64 = /^[A-Za-z0-9_-]+$/;

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unbase64url(value: string): Uint8Array<ArrayBuffer> {
  if (!B64.test(value) || value.length % 4 === 1) throw new SealError("open failed");
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  if (base64url(bytes) !== value || bytes.length < 16) throw new SealError("open failed");
  return bytes;
}

async function deriveKey(
  ikm: Uint8Array<ArrayBuffer>,
  label: string,
  epk: string,
  recipient: string,
): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: enc.encode(label),
      info: enc.encode(JSON.stringify([label, epk, recipient])),
    },
    keyMaterial,
    256,
  );
  try {
    return await crypto.subtle.importKey("raw", bits, "AES-GCM", false, ["encrypt", "decrypt"]);
  } finally {
    new Uint8Array(bits).fill(0);
  }
}

function aad(label: string, fields: readonly (string | number)[]): Uint8Array<ArrayBuffer> {
  return enc.encode(JSON.stringify([label, ...fields]));
}

export function isSealedBoxShape(value: unknown): value is SealedBox {
  if (!value || typeof value !== "object") return false;
  const box = value as Partial<SealedBox>;
  if (
    typeof box.epk !== "string" ||
    !PUBKEY.test(box.epk) ||
    typeof box.iv !== "string" ||
    !IV.test(box.iv) ||
    typeof box.ct !== "string"
  )
    return false;
  try {
    unbase64url(box.ct);
    return true;
  } catch {
    return false;
  }
}

export async function sealFor(
  recipientPubHex: string,
  plaintext: Uint8Array<ArrayBuffer>,
  label: string,
  aadFields: readonly (string | number)[],
): Promise<SealedBox> {
  if (!PUBKEY.test(recipientPubHex)) throw new SealError("seal failed");
  const eph = generateKeypair();
  let ikm: Uint8Array<ArrayBuffer> | undefined;
  try {
    ikm = await ecdhSharedSecret(eph.nostrPrivKey, recipientPubHex);
    const key = await deriveKey(ikm, label, eph.nostrPubkey, recipientPubHex);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aad(label, aadFields) },
      key,
      plaintext,
    );
    return { epk: eph.nostrPubkey, iv: bytesToHex(iv), ct: base64url(new Uint8Array(ct)) };
  } finally {
    eph.nostrPrivKey.fill(0);
    ikm?.fill(0);
  }
}

export async function openSealed(
  ourPrivKey: Uint8Array,
  box: SealedBox,
  label: string,
  aadFields: readonly (string | number)[],
): Promise<Uint8Array<ArrayBuffer>> {
  let ikm: Uint8Array<ArrayBuffer> | undefined;
  try {
    if (!isSealedBoxShape(box)) throw new Error("shape");
    const iv = hexToBytes(box.iv);
    const ct = unbase64url(box.ct);
    ikm = await ecdhSharedSecret(ourPrivKey, box.epk);
    const recipient = bytesToHex(schnorr.getPublicKey(ourPrivKey));
    const key = await deriveKey(ikm, label, box.epk, recipient);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: aad(label, aadFields) },
      key,
      ct,
    );
    return new Uint8Array(plain);
  } catch (error) {
    throw new SealError("open failed", error);
  } finally {
    ikm?.fill(0);
  }
}

export function openSealedAsMe(
  box: SealedBox,
  label: string,
  aadFields: readonly (string | number)[],
): Promise<Uint8Array<ArrayBuffer>> {
  return openSealed(requireCurrent().nostrPrivKey, box, label, aadFields);
}
