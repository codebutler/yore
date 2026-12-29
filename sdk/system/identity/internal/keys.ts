import {
  identityPersistenceRevision,
  assertIdentityPersistenceRevision,
} from "./identity-persistence.ts";
// The identity's key material: the Nostr secp256k1 keypair (BIP-340
// Schnorr) held in IndexedDB, and the operations that need its private half
// (sign, ECDH). System services (Mail, presence, sync, Nostr, YoreLink, the
// chat protocol) use it; programs and Wren never do: they read the public
// half through sdk/system/identity.ts. Signing as the user for programs
// comes later as a permission-gated API (G6a).
//
// The `screenName` field on the record is a generic display name used by
// every app that needs one (Buzz, Mail, Paint, DOOM). Identity creates new
// records with screenName: null; the first app that needs it (in practice
// Buzz's sign-on flow) fills it in via setScreenName.

import { bytesToHex, hexToBytes } from "../../../std/hex.ts";
import {
  getIdentity,
  onIdentityChange,
  setIdentity,
  updateIdentityFields,
  type IdentityPatch,
  type IdentityRecord,
} from "./identity-storage.ts";
import { migrateLegacyBuzzPrefs } from "./legacy-buzz-prefs.ts";
import { getAppValue, setAppValue } from "../../prefs.ts";
import {
  schnorr,
  getSharedSecret,
  utils as secpUtils,
} from "../../../../vendor/noble-secp/noble-secp.mjs";
import { cleanContactCard, EMPTY_CONTACT_CARD, type ContactCard } from "./contact-card.ts";
import { promiseFrom } from "../../../std/promise.ts";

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
  /** The user's My Card (every field empty until they fill it in). */
  card: ContactCard;
  prefs: Record<string, PrefValue>;
}

// A stored preference value. Most prefs are scalar (screen-name-derived flags,
// the preferred voice), but some apps persist a small object map under one key
// (settings-security's per-app permission gate → { [appId]: PermValue }).
export type PrefValue = string | boolean | Record<string, unknown>;

let cached: Identity | null = null;
let loadPromise: Promise<Identity> | null = null; // in-flight loadOrCreate(), shared by concurrent callers

let stopFollowing: (() => void) | null = null; // the stored identity's change watch

let cacheRevision = identityPersistenceRevision();
function syncIdentityLifetime(): void {
  const revision = identityPersistenceRevision();
  if (revision === cacheRevision) return;
  cacheRevision = revision;
  cached = null;
  loadPromise = null;
  stopFollowing?.();
  stopFollowing = null;
}

const prefsListeners = new Set<() => void>();

/** Hears that the desktop preferences may have changed, here or in another
 *  process that shares the store (heard once the identity was loaded). */
export function onPrefsChange(listener: () => void): () => void {
  prefsListeners.add(listener);
  return () => {
    prefsListeners.delete(listener);
  };
}

/** Copies the stored fields another app may change onto the loaded
 *  identity (the same object: callers hold it). */
function adoptFields(identity: Identity, rec: IdentityRecord): void {
  identity.screenName = rec.screenName;
  identity.profile = rec.profile || "";
  identity.card = cleanContactCard(rec.card) ?? EMPTY_CONTACT_CARD;
  identity.prefs = { ...(rec.prefs ?? DEFAULT_PREFS) };
  for (const listener of Array.from(prefsListeners)) listener();
}

/** Keeps the loaded identity's fields current when another process (another
 *  standalone app sharing the store) changes the stored record. */
function followStoredIdentity(revision: number): void {
  stopFollowing?.();
  stopFollowing = onIdentityChange(() => {
    void getIdentity().then(
      (rec) => {
        if (revision !== cacheRevision || !cached || !rec) return;
        if (rec.nostrPubkey === cached.nostrPubkey) adoptFields(cached, rec);
      },
      (error: unknown) => {
        console.error("[identity] could not re-read the changed identity", error);
      },
    );
  });
}

/** Writes the patch onto the stored identity and adopts what was stored. */
async function updateFields(patch: IdentityPatch): Promise<void> {
  syncIdentityLifetime();
  const revision = cacheRevision;
  const cur = cached ?? (await loadOrCreate());
  assertIdentityPersistenceRevision(revision);
  const rec = await updateIdentityFields(patch);
  assertIdentityPersistenceRevision(revision);
  if (!rec) throw new Error("identity record missing"); // loadOrCreate() always writes one first
  adoptFields(cur, rec);
}

/** Mint a throwaway secp keypair (tests / one-shot). Not persisted. */
export function generateKeypair(): {
  nostrPrivKey: Uint8Array<ArrayBuffer>;
  nostrPubkey: string;
} {
  const nostrPrivKey = secpUtils.randomSecretKey() as Uint8Array<ArrayBuffer>;
  const nostrPubkey = bytesToHex(schnorr.getPublicKey(nostrPrivKey));
  return { nostrPrivKey, nostrPubkey };
}

/** Derive the x-only hex Schnorr public key for a 32-byte private key. */
export function publicKeyForPrivateKey(privKey: Uint8Array): string {
  return bytesToHex(schnorr.getPublicKey(privKey));
}

// Desktop preferences kept on the identity record (the script permission
// grants). Buzz's own settings live in Prefs (legacy-buzz-prefs.ts).
const DEFAULT_PREFS: Record<string, PrefValue> = {};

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
    card: cleanContactCard(rec.card) ?? EMPTY_CONTACT_CARD,
    prefs: rec.prefs ?? { ...DEFAULT_PREFS },
  };
}

/** The whole identity, private key included, loading or creating it once. */
export async function loadOrCreate() {
  syncIdentityLifetime();
  const revision = cacheRevision;
  if (cached) return cached;
  // Concurrent callers must share ONE load. Otherwise two callers that both
  // arrive before `cached` is set each run getIdentity() → find no record on
  // first boot → generate a SEPARATE keypair → last setIdentity() wins, so the
  // identity churns (and anything derived from the discarded key is wrong).
  // Cache the in-flight promise so everyone awaits the same load.
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    let rec = await getIdentity();
    assertIdentityPersistenceRevision(revision);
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
      // Another process sharing the store may have created its keypair at
      // the same moment, and a store that keeps the first one dropped this
      // one: hold what was stored.
      rec = (await getIdentity()) ?? rec;
      assertIdentityPersistenceRevision(revision);
    } else if (!rec.prefs) {
      rec.prefs = { ...DEFAULT_PREFS };
    } else {
      const rest = migrateLegacyBuzzPrefs(rec.prefs, { get: getAppValue, set: setAppValue });
      if (rest) {
        rec.prefs = rest;
        await setIdentity(rec);
      }
    }
    assertIdentityPersistenceRevision(revision);
    cached = toIdentity(rec);
    followStoredIdentity(revision);
    return cached;
  })();
  return loadPromise;
}

/** Saves screen name, profile and/or My Card on the identity (the public
 *  setScreenName / setProfile / setCard call this). Only these fields are
 *  written, so another app's change to a different field stays. */
export async function saveIdentityFields(fields: {
  screenName?: string;
  profile?: string;
  card?: ContactCard;
}): Promise<void> {
  await updateFields({
    ...(fields.screenName !== undefined ? { screenName: fields.screenName } : {}),
    ...(fields.profile !== undefined ? { profile: fields.profile } : {}),
    ...(fields.card !== undefined ? { card: fields.card } : {}),
  });
}

/** Stores one desktop preference on the identity record (the script
 *  permission grants live here). Programs keep their values with Prefs. */
export async function setPref(key: string, value: PrefValue) {
  await updateFields({ prefs: { [key]: value } });
}

/** The loaded identity, private key included, or null before loadOrCreate. */
export function current() {
  syncIdentityLifetime();
  return cached;
}

/** Like `current()`, but throws if `loadOrCreate()` hasn't run yet. */
export function requireCurrent(): Identity {
  syncIdentityLifetime();
  if (!cached) throw new Error("identity not loaded — call loadOrCreate first");
  return cached;
}

/** BIP-340 Schnorr sign over `message` bytes. Returns 64-byte signature. */
export async function signBytes(
  signingPrivateKey: Uint8Array,
  message: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  const sig = await schnorr.signAsync(message, signingPrivateKey);
  return sig as Uint8Array<ArrayBuffer>;
}

/** BIP-340 Schnorr verify. `pubkeyHex` is 64-char x-only hex. */
export async function verifyBytes(
  pubkeyHex: string,
  message: Uint8Array,
  sig: Uint8Array,
): Promise<boolean> {
  try {
    const verified: unknown = await schnorr.verifyAsync(sig, message, hexToBytes(pubkeyHex));
    return verified === true;
  } catch {
    return false;
  }
}

/**
 * secp256k1 ECDH shared secret (32-byte x-coordinate) between our priv
 * and a peer's x-only pubkey. Used by Buzz invite sealing; Chirp DMs
 * use NIP-44 (Buzz invites) or NDK messages (Chirp DMs) instead.
 */
export function ecdhSharedSecret(
  ourPrivKey: Uint8Array,
  theirPubHex: string,
): Promise<Uint8Array<ArrayBuffer>> {
  return promiseFrom(() => {
    const xOnly = hexToBytes(theirPubHex);
    if (xOnly.byteLength !== 32) throw new Error("ecdh: peer pubkey must be 32 bytes");
    // BIP-340 even-Y lift → compressed SEC1 point for noble getSharedSecret.
    const compressed = new Uint8Array(33);
    compressed[0] = 0x02;
    compressed.set(xOnly, 1);
    const shared = getSharedSecret(ourPrivKey, compressed);
    // noble returns 33-byte compressed point; drop the prefix byte.
    return shared.slice(1);
  });
}
