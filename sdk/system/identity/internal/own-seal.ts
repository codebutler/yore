// A secret that a file of the user's has, sealed with a key made from the
// user's own identity. So whoever reads the file, or gets a copy of it, has no
// secret, while every desktop with that identity has it. (What is sealed for
// somebody else is sealed-box.ts's.)
//
// The same secret in the same place is always the same text: two desktops that
// seal an older file each by themselves write the same file, and sync sees no
// conflict. (It tells only that two texts are of one secret.)

import { bytesToHex, hexToBytes } from "../../../std/hex.ts";
import { identityPersistence } from "./identity-persistence.ts";
import { loadOrCreate } from "./keys.ts";

/** A nonce of 12 bytes, and at least the seal's 16. */
const SEALED = /^(?:[0-9a-f]{2}){28,}$/;

const bytes = (text: string) => new TextEncoder().encode(text);

interface Keys {
  readonly seal: CryptoKey;
  readonly nonce: CryptoKey;
}

/** By identity, then by what is sealed (a folder of letters has many). */
const made = new WeakMap<Uint8Array, Map<string, Promise<Keys>>>();

async function makeKeys(identity: Uint8Array, label: string): Promise<Keys> {
  const { subtle } = crypto;
  const from = await subtle.importKey("raw", new Uint8Array(identity), "HKDF", false, [
    "deriveBits",
  ]);
  const derived = async (use: string) =>
    subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: bytes(label), info: bytes(use) },
      from,
      256,
    );
  return {
    seal: await subtle.importKey("raw", await derived("seal"), "AES-GCM", false, [
      "encrypt",
      "decrypt",
    ]),
    nonce: await subtle.importKey(
      "raw",
      await derived("nonce"),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    ),
  };
}

function keysOf(identity: Uint8Array, label: string): Promise<Keys> {
  let its = made.get(identity);
  if (!its) made.set(identity, (its = new Map<string, Promise<Keys>>()));
  let keys = its.get(label);
  if (!keys) its.set(label, (keys = makeKeys(identity, label)));
  return keys;
}

/** What a seal is of: the same one for something else opens nothing. */
const whose = (label: string, of: readonly string[]) => bytes(JSON.stringify([label, ...of]));

/** `secret`, sealed. `label` names what kind of secret it is, and `of` which one. */
export async function sealOwn(
  identity: Uint8Array,
  label: string,
  of: readonly string[],
  secret: string,
): Promise<string> {
  const keys = await keysOf(identity, label);
  const all = bytes(JSON.stringify([...of, secret]));
  const iv = new Uint8Array(await crypto.subtle.sign("HMAC", keys.nonce, all)).slice(0, 12);
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: whose(label, of) },
    keys.seal,
    bytes(secret),
  );
  return bytesToHex(iv) + bytesToHex(new Uint8Array(sealed));
}

/** The secret, or null: it was sealed with another identity, or for something
 *  else. */
export async function openOwn(
  identity: Uint8Array,
  label: string,
  of: readonly string[],
  sealed: string,
): Promise<string | null> {
  if (!SEALED.test(sealed)) return null;
  const all = hexToBytes(sealed);
  const keys = await keysOf(identity, label);
  try {
    const secret = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: all.slice(0, 12), additionalData: whose(label, of) },
      keys.seal,
      all.slice(12),
    );
    return new TextDecoder().decode(secret);
  } catch {
    return null;
  }
}

/** One array for each key: what is made of a key is kept by the array. */
const before = new Map<string, Uint8Array>();

/** The keys of those the user was on this computer before. */
async function earlierKeys(): Promise<readonly Uint8Array[]> {
  try {
    const earlier = (await identityPersistence().earlierIdentities?.()) ?? [];
    return earlier.map(({ nostrPubkey, nostrPrivKey }) => {
      const key = before.get(nostrPubkey) ?? nostrPrivKey;
      before.set(nostrPubkey, key);
      return key;
    });
  } catch {
    // Nobody keeps them here.
    return [];
  }
}

/** The secret as the user may have it: sealed with their identity, or with one
 *  they had here before. Null: it was somebody else, or for something else. */
export async function openForUser(
  label: string,
  of: readonly string[],
  sealed: string,
): Promise<string | null> {
  const me = await loadOrCreate().catch(() => null);
  const secret = me && (await openOwn(me.nostrPrivKey, label, of, sealed));
  if (secret !== null) return secret;
  for (const key of await earlierKeys()) {
    const found = await openOwn(key, label, of, sealed);
    if (found !== null) return found;
  }
  return null;
}

/** `sealed`, made for the identity `to`: opened with `by` and sealed anew. As it
 *  is where `to` opens it already, and null where neither does. */
export async function sealFor(
  to: Uint8Array,
  by: Uint8Array | null,
  label: string,
  of: readonly string[],
  sealed: string,
): Promise<string | null> {
  if ((await openOwn(to, label, of, sealed)) !== null) return sealed;
  const secret = by && (await openOwn(by, label, of, sealed));
  if (secret === null) return null;
  const anew = await sealOwn(to, label, of, secret);
  return (await openOwn(to, label, of, anew)) === secret ? anew : null;
}

/** A file's text for another identity. `closed`: it has something sealed that
 *  stays so, and the text is as it was. */
export interface TextFor {
  readonly text: string;
  readonly closed: boolean;
}
