// pc-os/identity — the user's cryptographic identity as an INERT facade.
//
// SES: CryptoKey / CryptoKeyPair are host objects that must NEVER cross into a
// compartment (cf. [[pc-os-facade-host-object-leak]]). The host owns the Ed25519
// (signing) + X25519 (ECDH) private keys — re-imported from the `cb-identity`
// IndexedDB record by /legacy/identity — and a compartment only ever sees plain
// values: hex public keys, the screen name / profile / preference bag, and
// `Uint8Array` signatures / shared-bits (the same binary seam as pc-os/vfs
// readBytes). sign() / verify() / deriveBits() run host-side against the held
// CryptoKeys; nothing returned or accepted carries a host reference. Identity is
// the foundation every signed-message / collab-attribution app builds on (mail,
// wire, buzz, paint/sheet/slide collab). (escape-e2e #18.)
import * as ident from "/legacy/identity.js";

/** The user's identity as plain, inert data — no CryptoKey crosses the boundary. */
export interface Identity {
  /** Ed25519 public key (hex) — the stable user identity. */
  signingPubkey: string;
  /** X25519 public key (hex) — announced in presence so peers can derive an ECDH secret. */
  ecdhPubkey: string;
  /** Display name, or null until an app (e.g. a sign-on flow) sets one. */
  screenName: string | null;
  /** Free-text profile / away blurb. */
  profile: string;
  /** App preference bag (sounds / read-receipts / away-message / …). */
  prefs: Record<string, unknown>;
}

// The host-realm rehydrated record (carries live CryptoKeys we read host-side but
// never surface). Only the inert fields are projected into an Identity.
interface RawIdentity {
  signingPubkey: string;
  ecdhPubkey: string;
  screenName: string | null;
  profile?: string;
  prefs?: Record<string, unknown>;
  signingPrivateKey: CryptoKey;
  ecdhPrivateKey: CryptoKey;
}

const subtle = (): SubtleCrypto => globalThis.crypto.subtle;

function snapshot(rec: RawIdentity | null): Identity | null {
  if (!rec) return null;
  return {
    signingPubkey: rec.signingPubkey,
    ecdhPubkey: rec.ecdhPubkey,
    screenName: rec.screenName ?? null,
    profile: rec.profile ?? "",
    prefs: { ...rec.prefs },
  };
}

/** Load the persisted identity, generating a fresh keypair on first run. */
export async function loadOrCreate(): Promise<Identity> {
  const snap = snapshot(await ident.loadOrCreate());
  if (!snap) throw new Error("identity: loadOrCreate yielded no record");
  return snap;
}

/** The currently-loaded identity, or null before loadOrCreate() has run. */
export function current(): Identity | null {
  return snapshot(ident.current());
}

/** Set the display name (persisted). */
export async function setScreenName(name: string): Promise<void> {
  await ident.setScreenName(name);
}

/** Set the free-text profile / away blurb (persisted). */
export async function setProfile(text: string): Promise<void> {
  await ident.setProfile(text);
}

/** Set a single preference (persisted). */
export async function setPref(key: string, value: unknown): Promise<void> {
  await ident.setPref(key, value);
}

/** Sign a message with the user's Ed25519 private key; returns the 64-byte signature. */
export async function sign(message: Uint8Array): Promise<Uint8Array> {
  const rec: RawIdentity = await ident.loadOrCreate();
  const sig = await subtle().sign({ name: "Ed25519" }, rec.signingPrivateKey, new Uint8Array(message));
  return new Uint8Array(sig);
}

/** Verify an Ed25519 signature against a signer's hex public key. */
export async function verify(signerPubkeyHex: string, signature: Uint8Array, message: Uint8Array): Promise<boolean> {
  const key = await subtle().importKey("raw", new Uint8Array(ident.hexToBytes(signerPubkeyHex)), { name: "Ed25519" }, true, ["verify"]);
  return subtle().verify({ name: "Ed25519" }, key, new Uint8Array(signature), new Uint8Array(message));
}

/** Derive a 32-byte X25519 shared secret with a peer's hex ECDH public key. */
export async function deriveBits(peerEcdhPubkeyHex: string): Promise<Uint8Array> {
  const rec: RawIdentity = await ident.loadOrCreate();
  const peerPub = await subtle().importKey("raw", new Uint8Array(ident.hexToBytes(peerEcdhPubkeyHex)), { name: "X25519" }, true, []);
  const bits = await subtle().deriveBits({ name: "X25519", public: peerPub }, rec.ecdhPrivateKey, 256);
  return new Uint8Array(bits);
}

/** Byte ↔ hex helpers (pure) for envelope encoding, shared with the signing path. */
export const bytesToHex = (bytes: Uint8Array): string => ident.bytesToHex(bytes);
export const hexToBytes = (hex: string): Uint8Array => ident.hexToBytes(hex);
