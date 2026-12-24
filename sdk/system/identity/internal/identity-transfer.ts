// A portable, encrypted section for browser-to-native identity migration.
// This is data only: the caller owns browser export, native staging, and the
// eventual atomic profile activation. Never log the plaintext or passphrase.
import { bytesToHex } from "../../../std/hex.ts";
import { schnorr } from "../../../../vendor/noble-secp/noble-secp.mjs";
import type { NetFsIdentity } from "../../neighbors/identity.ts";
import type { IdentityRecord } from "./identity-storage.ts";

const SCHEMA = 1;
const ITERATIONS = 600_000;
const AAD = new TextEncoder().encode("yore.identity-transfer.v1");
const MAX_ENVELOPE_BYTES = 1024 * 1024;
const MAX_PLAINTEXT_BYTES = 256 * 1024;
const unsafeKeys = new Set(["__proto__", "constructor", "prototype"]);

export interface IdentityTransferData {
  readonly identity: IdentityRecord;
  readonly neighbors: NetFsIdentity | null;
}

interface Envelope {
  schema: 1;
  kdf: "PBKDF2-HMAC-SHA256";
  iterations: number;
  salt: string;
  cipher: "AES-256-GCM";
  iv: string;
  ciphertext: string;
}

function asObject(
  value: unknown,
  label: string,
  keys?: readonly string[],
): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
  )
    throw new TypeError(`Invalid ${label}`);
  if (Reflect.ownKeys(value).length !== Object.keys(value).length)
    throw new TypeError(`Invalid ${label} properties`);
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (unsafeKeys.has(key) || (keys && !keys.includes(key)))
      throw new TypeError(`Unsupported ${label} property`);
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (!descriptor || !("value" in descriptor)) throw new TypeError(`Invalid ${label} accessor`);
  }
  return record;
}

function plainJson(value: unknown, depth = 0, seen = new Set<object>()): void {
  if (depth > 32) throw new TypeError("Identity preference is too deep");
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (typeof value !== "object") throw new TypeError("Unsupported identity preference");
  if (seen.has(value)) throw new TypeError("Cyclic identity preference");
  seen.add(value);
  if (Array.isArray(value)) {
    if (
      Object.getPrototypeOf(value) !== Array.prototype ||
      Reflect.ownKeys(value).length !== value.length + 1
    )
      throw new TypeError("Unsupported identity preference array");
    for (let index = 0; index < value.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !("value" in descriptor))
        throw new TypeError("Sparse identity preference array");
      plainJson(descriptor.value, depth + 1, seen);
    }
    return;
  }
  const record = asObject(value, "identity preference");
  for (const key of Object.keys(record)) plainJson(record[key], depth + 1, seen);
}

function validIdentity(value: unknown): IdentityRecord {
  const row = asObject(value, "identity", [
    "nostrPrivKey",
    "nostrPubkey",
    "screenName",
    "profile",
    "prefs",
    "createdTs",
  ]);
  const secret = row.nostrPrivKey;
  if (!(secret instanceof Uint8Array) || secret.byteLength !== 32)
    throw new TypeError("Identity private key must contain 32 bytes");
  if (typeof row.nostrPubkey !== "string" || !/^[0-9a-f]{64}$/.test(row.nostrPubkey))
    throw new TypeError("Invalid identity public key");
  let actual: string;
  try {
    actual = bytesToHex(schnorr.getPublicKey(secret));
  } catch {
    throw new TypeError("Invalid identity private key");
  }
  if (actual !== row.nostrPubkey) throw new TypeError("Identity keys do not match");
  if (row.screenName !== null && typeof row.screenName !== "string")
    throw new TypeError("Invalid identity screen name");
  if (row.profile !== undefined && typeof row.profile !== "string")
    throw new TypeError("Invalid identity profile");
  if (
    row.createdTs !== undefined &&
    (typeof row.createdTs !== "number" || !Number.isFinite(row.createdTs))
  )
    throw new TypeError("Invalid identity creation time");
  if (row.prefs !== undefined) {
    asObject(row.prefs, "identity preferences");
    plainJson(row.prefs);
  }
  return row as unknown as IdentityRecord;
}

function validNeighbors(value: unknown, pubkey: string): NetFsIdentity | null {
  if (value === null) return null;
  const row = asObject(value, "neighbor settings", [
    "pubkey",
    "hostname",
    "sharedPaths",
    "sharingEnabled",
    "stopped",
    "createdTs",
  ]);
  if (
    typeof row.pubkey !== "string" ||
    typeof row.hostname !== "string" ||
    !row.hostname ||
    !Array.isArray(row.sharedPaths) ||
    row.sharedPaths.some((part) => typeof part !== "string") ||
    typeof row.sharingEnabled !== "boolean" ||
    (row.stopped !== undefined &&
      !(Array.isArray(row.stopped) && row.stopped.every((part) => typeof part === "string"))) ||
    (row.createdTs !== undefined &&
      (typeof row.createdTs !== "number" || !Number.isFinite(row.createdTs)))
  )
    throw new TypeError("Invalid neighbor settings");
  plainJson(row.sharedPaths);
  // An older browser record may carry the retired separate NetFS key. The
  // desktop has one identity: keep the settings and correct that public key.
  return { ...(row as unknown as NetFsIdentity), pubkey };
}

function base64(bytes: Uint8Array): string {
  const pieces: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 32768)
    pieces.push(String.fromCharCode(...bytes.subarray(offset, offset + 32768)));
  return btoa(pieces.join(""));
}

function unbase64(text: unknown, exactSize?: number): Uint8Array<ArrayBuffer> {
  if (
    typeof text !== "string" ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(text)
  )
    throw new TypeError("Invalid identity transfer bytes");
  const binary = atob(text);
  if (exactSize !== undefined && binary.length !== exactSize)
    throw new TypeError("Invalid identity transfer byte length");
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function passphraseBytes(passphrase: string): Uint8Array<ArrayBuffer> {
  if (typeof passphrase !== "string" || passphrase.length < 16 || passphrase.length > 1024)
    throw new TypeError("Use a passphrase of 16 to 1024 characters");
  return new TextEncoder().encode(passphrase);
}

async function derive(passphrase: string, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", passphraseBytes(passphrase), "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: ITERATIONS, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Encrypt the identity and neighbor settings as one portable section. */
export async function sealIdentityTransfer(
  data: IdentityTransferData,
  passphrase: string,
): Promise<string> {
  const identity = validIdentity(data.identity);
  const neighbors = validNeighbors(data.neighbors, identity.nostrPubkey);
  const plaintext = JSON.stringify({
    schema: SCHEMA,
    identity: { ...identity, nostrPrivKey: base64(identity.nostrPrivKey) },
    neighbors,
  });
  const bytes = new TextEncoder().encode(plaintext);
  if (bytes.length > MAX_PLAINTEXT_BYTES) throw new TypeError("Identity transfer is too large");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await derive(passphrase, salt);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: AAD }, key, bytes),
  );
  const envelope: Envelope = {
    schema: SCHEMA,
    kdf: "PBKDF2-HMAC-SHA256",
    iterations: ITERATIONS,
    salt: base64(salt),
    cipher: "AES-256-GCM",
    iv: base64(iv),
    ciphertext: base64(ciphertext),
  };
  return JSON.stringify(envelope);
}

/** Authenticate and decode. No identity record is written until this succeeds. */
export async function openIdentityTransfer(
  text: string,
  passphrase: string,
): Promise<IdentityTransferData> {
  if (typeof text !== "string" || text.length > MAX_ENVELOPE_BYTES)
    throw new TypeError("Identity transfer is too large");
  const envelope = asObject(JSON.parse(text), "identity transfer envelope", [
    "schema",
    "kdf",
    "iterations",
    "salt",
    "cipher",
    "iv",
    "ciphertext",
  ]);
  if (
    Object.keys(envelope).length !== 7 ||
    envelope.schema !== SCHEMA ||
    envelope.kdf !== "PBKDF2-HMAC-SHA256" ||
    envelope.iterations !== ITERATIONS ||
    envelope.cipher !== "AES-256-GCM"
  )
    throw new TypeError("Unsupported identity transfer format");
  const salt = unbase64(envelope.salt, 16);
  const iv = unbase64(envelope.iv, 12);
  const ciphertext = unbase64(envelope.ciphertext);
  if (ciphertext.byteLength < 16 || ciphertext.byteLength > MAX_PLAINTEXT_BYTES + 16)
    throw new TypeError("Invalid identity transfer ciphertext length");
  const key = await derive(passphrase, salt);
  const bytes = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData: AAD },
    key,
    ciphertext,
  );
  const decoded = asObject(
    JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
    "identity transfer payload",
    ["schema", "identity", "neighbors"],
  );
  if (Object.keys(decoded).length !== 3 || decoded.schema !== SCHEMA)
    throw new TypeError("Invalid identity transfer payload");
  const row = asObject(decoded.identity, "identity", [
    "nostrPrivKey",
    "nostrPubkey",
    "screenName",
    "profile",
    "prefs",
    "createdTs",
  ]);
  const identity = validIdentity({ ...row, nostrPrivKey: unbase64(row.nostrPrivKey, 32) });
  return { identity, neighbors: validNeighbors(decoded.neighbors, identity.nostrPubkey) };
}
