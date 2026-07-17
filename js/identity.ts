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

import { getIdentity, setIdentity } from "./identity-storage.ts";

let cached: { screenName: any; profile: any; prefs: any; signingPubkey?: any; ecdhPubkey?: any; signingPublicKey?: CryptoKey; signingPrivateKey?: CryptoKey; ecdhPrivateKey?: CryptoKey; } = null;
let loadPromise: Promise<{ signingPubkey: any; ecdhPubkey: any; signingPublicKey: CryptoKey; signingPrivateKey: CryptoKey; ecdhPrivateKey: CryptoKey; screenName: any; profile: any; prefs: any; }> = null; // in-flight loadOrCreate(), shared by concurrent callers

function bytesToHex(bytes: Iterable<unknown> | ArrayLike<unknown>) {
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
  const signing = /** @type {CryptoKeyPair} */ (
    await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])
  );
  const ecdh = /** @type {CryptoKeyPair} */ (
    await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])
  );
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

async function rehydrate(rec: unknown) {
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
    prefs: rec.prefs,
  };
}

export async function setScreenName(name: string) {
  if (!cached) await loadOrCreate();
  cached.screenName = name;
  const rec = await getIdentity();
  rec.screenName = name;
  await setIdentity(rec);
}

export async function setProfile(text: string) {
  if (!cached) await loadOrCreate();
  cached.profile = text;
  const rec = await getIdentity();
  rec.profile = text;
  await setIdentity(rec);
}

export async function setPref(key: string, value: string | boolean) {
  if (!cached) await loadOrCreate();
  cached.prefs[key] = value;
  const rec = await getIdentity();
  rec.prefs = { ...rec.prefs, [key]: value };
  await setIdentity(rec);
}

export function current() {
  return cached;
}

export { bytesToHex, hexToBytes };
