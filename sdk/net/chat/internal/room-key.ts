// Private room v3 key schedule: one slug-salted PBKDF2 master, then separate
// HKDF outputs for action sealing, the opaque Trystero room name, and its
// signaling password. The legacy key below only reads stored v2 metadata.
import { bytesToHex } from "../../../std/hex.ts";

const enc = new TextEncoder();
export const ROOM_KDF_ITERATIONS = 600_000;

export type RoomSecrets = {
  kv: 3;
  sealKey: CryptoKey;
  transportName: string;
  signalSecret: string;
};

const cache = new Map<string, Promise<RoomSecrets>>();

export function deriveRoomSecrets(password: string, slug: string): Promise<RoomSecrets> {
  const cacheKey = slug + "\0" + password;
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  const pending = derive(password, slug).catch((error: unknown) => {
    cache.delete(cacheKey);
    throw error;
  });
  cache.set(cacheKey, pending);
  return pending;
}

async function derive(password: string, slug: string): Promise<RoomSecrets> {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, [
    "deriveBits",
  ]);
  const master = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: enc.encode("yore-chat-room-v3:" + slug),
      iterations: ROOM_KDF_ITERATIONS,
    },
    base,
    256,
  );
  const hkdf = await crypto.subtle.importKey("raw", master, "HKDF", false, ["deriveBits"]);
  const expand = (purpose: string, bits: number) =>
    crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: new Uint8Array(),
        info: enc.encode("yore-chat-room-v3:" + purpose),
      },
      hkdf,
      bits,
    );
  const [sealBits, transportBits, signalBits] = await Promise.all([
    expand("seal", 128),
    expand("transport", 128),
    expand("signal", 256),
  ]);
  const sealKey = await crypto.subtle.importKey("raw", sealBits, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
  return {
    kv: 3,
    sealKey,
    transportName: "yore-buzz-private-" + bytesToHex(new Uint8Array(transportBits)),
    signalSecret: bytesToHex(new Uint8Array(signalBits)),
  };
}

/** Exact v2 derivation, retained only to migrate sealed room metadata. */
export async function legacyRoomKey(password: string, slug: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: enc.encode("yore-buzz-room:" + slug),
      iterations: 100_000,
      hash: "SHA-256",
    },
    base,
    { name: "AES-GCM", length: 128 },
    false,
    ["encrypt", "decrypt"],
  );
}
