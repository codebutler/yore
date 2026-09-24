// Identity: one Nostr secp256k1 keypair (BIP-340 Schnorr), held in
// IndexedDB across sessions. The x-only pubkey (64-hex) is the stable
// user identity — same key signs Buzz/Mail/collab envelopes and (via
// js/nostr/) Nostr events / Blossom auth. ECDH for sealed payloads
// (Buzz invites) uses the same secret.
//
// The `screenName` field on the record is a generic display name used
// by every app that needs one (Buzz, Mail, Paint, DOOM). Identity
// creates new records with screenName: null; the first app that needs
// it (in practice Buzz's sign-on flow) fills it in via setScreenName.
// Keeping autogen out of this layer prevents identity from reaching
// into app code for a default value.

/**
 * Who this desktop's user is: the public key that signs what they send, their screen name and profile.
 *
 * The same identity signs Buzz, Mail and collaboration messages. Scripts
 * read its public half; the private key never leaves the desktop.
 *
 * @example
 * ```wren
 * import "identity" for Identity
 * var me = Identity.me()
 * System.print(me.pubkey.count) //> 64
 * ```
 *
 * @wren-service Identity
 */

import { getIdentity, setIdentity, type IdentityRecord } from "./identity-storage.ts";
import { schnorr, getSharedSecret, utils as secpUtils } from "../vendor/noble-secp/noble-secp.mjs";

/** The public half of the identity: what a script may read.
 *  @wren-name IdentityCard */
export interface PublicIdentity {
  /** The public key, 64 hex digits: the stable id others know this user by. */
  readonly pubkey: string;
  /** The screen name, or null before the user has chosen one. */
  readonly screenName: string | null;
  /** The profile text ("" when empty). */
  readonly profile: string;
}

/**
 * This user's public key, screen name and profile.
 *
 * @example
 * ```wren
 * import "identity" for Identity
 * System.print(Identity.me().profile is String) //> true
 * ```
 *
 * @wren-name me
 */
export async function publicIdentity(): Promise<PublicIdentity> {
  const id = await loadOrCreate();
  return { pubkey: id.nostrPubkey, screenName: id.screenName, profile: id.profile };
}

// The rehydrated in-memory identity. `signing*` / `ecdh*` names are kept
// so Trystero apps that already pass those fields keep compiling; both
// pair aliases point at the single Nostr key.
export interface Identity {
  signingPubkey: string;
  ecdhPubkey: string;
  signingPrivateKey: Uint8Array<ArrayBuffer>;
  ecdhPrivateKey: Uint8Array<ArrayBuffer>;
  /** Same bytes as signingPubkey — Nostr npub hex. */
  nostrPubkey: string;
  /** Same bytes as signingPrivateKey — Nostr nsec raw. */
  nostrPrivKey: Uint8Array<ArrayBuffer>;
  screenName: string | null;
  profile: string;
  prefs: Record<string, PrefValue>;
}

// A stored preference value. Most prefs are scalar (screen-name-derived flags,
// the preferred voice), but some apps persist a small object map under one key
// (settings-security's per-app permission gate → { [appId]: PermValue }).
export type PrefValue = string | boolean | Record<string, unknown>;

let cached: Identity | null = null;
let loadPromise: Promise<Identity> | null = null; // in-flight loadOrCreate(), shared by concurrent callers

/** @wren-hidden a byte helper, not identity */
export function bytesToHex(bytes: ArrayLike<number>) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** @wren-hidden a byte helper, not identity */
export function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

/** Mint a throwaway secp keypair (tests / one-shot). Not persisted.
 *  @wren-hidden it hands back a private key */
export function generateKeypair(): {
  nostrPrivKey: Uint8Array<ArrayBuffer>;
  nostrPubkey: string;
} {
  const nostrPrivKey = secpUtils.randomSecretKey() as Uint8Array<ArrayBuffer>;
  const nostrPubkey = bytesToHex(schnorr.getPublicKey(nostrPrivKey));
  return { nostrPrivKey, nostrPubkey };
}

const DEFAULT_PREFS = {
  soundsEnabled: true,
  sendReadReceipts: true,
  shareActivity: true,
  awayMessage: "I am away from my computer right now.",
};

function toIdentity(rec: IdentityRecord): Identity {
  const priv = rec.nostrPrivKey;
  return {
    signingPubkey: rec.nostrPubkey,
    ecdhPubkey: rec.nostrPubkey,
    signingPrivateKey: priv,
    ecdhPrivateKey: priv,
    nostrPubkey: rec.nostrPubkey,
    nostrPrivKey: priv,
    screenName: rec.screenName,
    profile: rec.profile || "",
    prefs: rec.prefs ?? { ...DEFAULT_PREFS },
  };
}

/** @wren-hidden the whole identity, private key included; scripts read me() */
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
      const kp = generateKeypair();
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
    cached = toIdentity(rec);
    return cached;
  })();
  return loadPromise;
}

async function currentRecord(): Promise<IdentityRecord> {
  const rec = await getIdentity();
  if (!rec) throw new Error("identity record missing"); // loadOrCreate() always writes one first
  return rec;
}

/**
 * Changes the user's screen name: what Buzz, Mail and the log-on panel show.
 */
export async function setScreenName(name: string): Promise<void> {
  const cur = cached ?? (await loadOrCreate());
  cur.screenName = name;
  const rec = await currentRecord();
  rec.screenName = name;
  await setIdentity(rec);
}

/** Changes the user's profile text (Buzz's Get Info shows it). */
export async function setProfile(text: string): Promise<void> {
  const cur = cached ?? (await loadOrCreate());
  cur.profile = text;
  const rec = await currentRecord();
  rec.profile = text;
  await setIdentity(rec);
}

/** @wren-hidden apps' own settings; scripts keep theirs with Storage */
export async function setPref(key: string, value: PrefValue) {
  const cur = cached ?? (await loadOrCreate());
  cur.prefs[key] = value;
  const rec = await currentRecord();
  rec.prefs = { ...rec.prefs, [key]: value };
  await setIdentity(rec);
}

/** @wren-hidden the whole identity, private key included */
export function current() {
  return cached;
}

/** Like `current()`, but throws if `loadOrCreate()` hasn't run yet.
 *  @wren-hidden the whole identity, private key included */
export function requireCurrent(): Identity {
  if (!cached) throw new Error("identity not loaded — call loadOrCreate first");
  return cached;
}

/** BIP-340 Schnorr sign over `message` bytes. Returns 64-byte signature.
 *  @wren-hidden takes a private key; signing as the user lands in G6a */
export async function signBytes(
  signingPrivateKey: Uint8Array,
  message: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  const sig = await schnorr.signAsync(message, signingPrivateKey);
  return sig as Uint8Array<ArrayBuffer>;
}

/** BIP-340 Schnorr verify. `pubkeyHex` is 64-char x-only hex.
 *  @wren-hidden lands with signing in G6a */
export async function verifyBytes(
  pubkeyHex: string,
  message: Uint8Array,
  sig: Uint8Array,
): Promise<boolean> {
  try {
    return await schnorr.verifyAsync(sig, message, hexToBytes(pubkeyHex));
  } catch {
    return false;
  }
}

/**
 * secp256k1 ECDH shared secret (32-byte x-coordinate) between our priv
 * and a peer's x-only pubkey. Used by Buzz invite sealing; Chirp DMs
 * use NIP-44 (Buzz invites) or NDK messages (Chirp DMs) instead.
 * @wren-hidden takes a private key
 */
export async function ecdhSharedSecret(
  ourPrivKey: Uint8Array,
  theirPubHex: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const xOnly = hexToBytes(theirPubHex);
  if (xOnly.byteLength !== 32) throw new Error("ecdh: peer pubkey must be 32 bytes");
  // BIP-340 even-Y lift → compressed SEC1 point for noble getSharedSecret.
  const compressed = new Uint8Array(33);
  compressed[0] = 0x02;
  compressed.set(xOnly, 1);
  const shared = getSharedSecret(ourPrivKey, compressed);
  // noble returns 33-byte compressed point; drop the prefix byte.
  return shared.slice(1) as Uint8Array<ArrayBuffer>;
}
