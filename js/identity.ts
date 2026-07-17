// Identity: Ed25519 signing keypair + X25519 ECDH keypair, both held in
// IndexedDB across sessions. The Ed25519 pubkey is the stable user
// identity; the X25519 pubkey is announced in presence so peers can
// derive shared secrets for invite encryption.
//
// The `screenName` field on the record is a generic display name used
// by every app that needs one (Buzz, Mail, Paint, DOOM). Identity
// creates new records with screenName: null; the first app that needs
// it (in practice Buzz's sign-on flow) fills it in via setScreenName.
// Keeping autogen out of this layer prevents identity from reaching
// into app code for a default value.

import { getIdentity, setIdentity, type IdentityRecord } from "./identity-storage.ts";

// The rehydrated in-memory identity: pubkeys as hex + live CryptoKey
// handles for signing/deriving, plus the user-facing metadata.
export interface Identity {
  signingPubkey: string;
  ecdhPubkey: string;
  signingPublicKey: CryptoKey;
  signingPrivateKey: CryptoKey;
  ecdhPrivateKey: CryptoKey;
  screenName: string | null;
  profile: string;
  prefs: Record<string, PrefValue>;
}

// A stored preference value. Most prefs are scalar (screen-name-derived flags,
// the preferred voice), but some apps persist a small object map under one key
// (settings-sharing's per-app permission gate → { [appId]: PermValue }).
export type PrefValue = string | boolean | Record<string, unknown>;

let cached: Identity | null = null;
let loadPromise: Promise<Identity> | null = null; // in-flight loadOrCreate(), shared by concurrent callers

function bytesToHex(bytes: ArrayLike<number>) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

async function exportRaw(key: CryptoKey) {
  const buf = await crypto.subtle.exportKey("raw", key);
  return new Uint8Array(buf);
}

async function exportPkcs8(key: CryptoKey) {
  const buf = await crypto.subtle.exportKey("pkcs8", key);
  return new Uint8Array(buf);
}

async function generateKeypair() {
  const signing = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const ecdh = (await crypto.subtle.generateKey({ name: "X25519" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const signingPub = await exportRaw(signing.publicKey);
  const signingPriv = await exportPkcs8(signing.privateKey);
  const ecdhPub = await exportRaw(ecdh.publicKey);
  const ecdhPriv = await exportPkcs8(ecdh.privateKey);
  return {
    signingPubkey: bytesToHex(signingPub),
    signingPrivKey: signingPriv,
    ecdhPubkey: bytesToHex(ecdhPub),
    ecdhPrivKey: ecdhPriv,
  };
}

const DEFAULT_PREFS = {
  soundsEnabled: true,
  sendReadReceipts: true,
  shareActivity: true,
  awayMessage: "I am away from my computer right now.",
};

export async function loadOrCreate() {
  if (cached) return cached;
  // Concurrent callers must share ONE load. Otherwise two callers that both
  // arrive before `cached` is set each run getIdentity() → find no record on
  // first boot → generate a SEPARATE keypair → last setIdentity() wins, so the
  // identity churns (and anything derived from the discarded key is wrong).
  // Cache the in-flight promise so everyone awaits the same load.
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    let rec = await getIdentity();
    if (!rec) {
      const kp = await generateKeypair();
      rec = {
        ...kp,
        screenName: null,
        profile: "",
        prefs: { ...DEFAULT_PREFS },
        createdTs: Date.now(),
      };
      await setIdentity(rec);
    } else if (!rec.prefs) {
      rec.prefs = { ...DEFAULT_PREFS };
    }
    cached = await rehydrate(rec);
    return cached;
  })();
  return loadPromise;
}

async function rehydrate(rec: IdentityRecord): Promise<Identity> {
  // Re-import the private keys as CryptoKey objects so we can sign / derive
  // without re-reading IndexedDB on every operation.
  const signingPrivateKey = await crypto.subtle.importKey(
    "pkcs8",
    rec.signingPrivKey,
    { name: "Ed25519" },
    false,
    ["sign"],
  );
  const signingPublicKey = await crypto.subtle.importKey(
    "raw",
    hexToBytes(rec.signingPubkey),
    { name: "Ed25519" },
    true,
    ["verify"],
  );
  const ecdhPrivateKey = await crypto.subtle.importKey(
    "pkcs8",
    rec.ecdhPrivKey,
    { name: "X25519" },
    false,
    ["deriveBits"],
  );
  return {
    signingPubkey: rec.signingPubkey,
    ecdhPubkey: rec.ecdhPubkey,
    signingPublicKey,
    signingPrivateKey,
    ecdhPrivateKey,
    screenName: rec.screenName,
    profile: rec.profile || "",
    prefs: rec.prefs ?? { ...DEFAULT_PREFS },
  };
}

async function currentRecord(): Promise<IdentityRecord> {
  const rec = await getIdentity();
  if (!rec) throw new Error("identity record missing"); // loadOrCreate() always writes one first
  return rec;
}

export async function setScreenName(name: string) {
  const cur = cached ?? (await loadOrCreate());
  cur.screenName = name;
  const rec = await currentRecord();
  rec.screenName = name;
  await setIdentity(rec);
}

export async function setProfile(text: string) {
  const cur = cached ?? (await loadOrCreate());
  cur.profile = text;
  const rec = await currentRecord();
  rec.profile = text;
  await setIdentity(rec);
}

export async function setPref(key: string, value: PrefValue) {
  const cur = cached ?? (await loadOrCreate());
  cur.prefs[key] = value;
  const rec = await currentRecord();
  rec.prefs = { ...rec.prefs, [key]: value };
  await setIdentity(rec);
}

export function current() {
  return cached;
}

export { bytesToHex, hexToBytes };
