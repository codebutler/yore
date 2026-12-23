// What keeps an SMB 3 connection between the two that agreed on it: the hash
// over how it began, the keys that come from it, and sealed messages.
// ([MS-SMB2] 3.1.4.2, 3.1.4.3, 3.3.5.4, 3.3.5.5)
import { sp800108Kdf } from "./crypto.ts";
import { concatBytes, SMB2_DIALECT } from "./types.ts";

/** AES-128-GCM, the one cipher spoken here ([MS-SMB2] 2.2.3.1.2). */
export const SMB3_CIPHER_AES128_GCM = 0x0002;
/** How a sealed message begins: 0xFD 'S' 'M' 'B'. */
export const SMB3_SEALED_ID = 0x424d53fd;
const SEALED_HEADER = 52;
/** What of the header the seal covers begins with the nonce. */
const COVERED_FROM = 20;
const NONCE = 12;

const own = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(bytes);
const label = (text: string) => new TextEncoder().encode(`${text}\0`);

export async function sha512(...parts: readonly Uint8Array[]): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-512", own(concatBytes(...parts))));
}

/** The hash over a connection's beginning before anything was said. */
export const PREAUTH_START: Uint8Array = new Uint8Array(64);
/** That hash once `message` was said too. */
export const preauthNext = (hash: Uint8Array, message: Uint8Array): Promise<Uint8Array> =>
  sha512(hash, message);

export interface Smb3Keys {
  readonly signing: Uint8Array;
  /** What the client seals with, and what the server does. */
  readonly fromClient: Uint8Array;
  readonly fromServer: Uint8Array;
}

/** The keys of a session. `preauth` is its hash over all up to and with the
 *  client's last SESSION_SETUP, and counts from 3.1.1 on. */
export async function smb3Keys(
  dialect: number,
  sessionKey: Uint8Array,
  preauth: Uint8Array,
): Promise<Smb3Keys> {
  const key = new Uint8Array(16);
  key.set(sessionKey.subarray(0, 16));
  if (dialect < SMB2_DIALECT.V300) return { signing: key, fromClient: key, fromServer: key };
  const newest = dialect >= SMB2_DIALECT.V311;
  const make = (name: string, older: string, olderContext: string) =>
    sp800108Kdf(key, label(newest ? name : older), newest ? preauth : label(olderContext), 128);
  return {
    signing: await make("SMBSigningKey", "SMB2AESCMAC", "SmbSign"),
    fromClient: await make("SMBC2SCipherKey", "SMB2AESCCM", "ServerIn "),
    fromServer: await make("SMBS2CCipherKey", "SMB2AESCCM", "ServerOut"),
  };
}

const cipher = (key: Uint8Array, use: "encrypt" | "decrypt") =>
  crypto.subtle.importKey("raw", own(key), { name: "AES-GCM" }, false, [use]);

/** Seals messages with one key. No two get the same nonce, which would open
 *  both. */
export function smb3Sealer(
  key: Uint8Array,
  sessionId: bigint,
): (message: Uint8Array) => Promise<Uint8Array> {
  const imported = cipher(key, "encrypt");
  const nonce = new Uint8Array(NONCE);
  crypto.getRandomValues(nonce.subarray(8));
  let count = 0n;
  return async (message) => {
    const out = new Uint8Array(SEALED_HEADER + message.length);
    const view = new DataView(out.buffer);
    new DataView(nonce.buffer).setBigUint64(0, count++, true);
    view.setUint32(0, SMB3_SEALED_ID, true);
    out.set(nonce, COVERED_FROM);
    view.setUint32(36, message.length, true);
    view.setUint16(42, 1, true);
    view.setBigUint64(44, sessionId, true);
    const sealed = new Uint8Array(
      await crypto.subtle.encrypt(
        {
          name: "AES-GCM",
          iv: out.slice(COVERED_FROM, COVERED_FROM + NONCE),
          additionalData: out.slice(COVERED_FROM, SEALED_HEADER),
        },
        await imported,
        own(message),
      ),
    );
    out.set(sealed.subarray(0, message.length), SEALED_HEADER);
    out.set(sealed.subarray(message.length), 4);
    return out;
  };
}

/** Which session a sealed message says it is of; null when it is none. */
export function sealedFor(message: Uint8Array): bigint | null {
  if (message.length <= SEALED_HEADER) return null;
  const view = new DataView(message.buffer, message.byteOffset, message.byteLength);
  if (view.getUint32(0, true) !== SMB3_SEALED_ID || view.getUint16(42, true) !== 1) return null;
  if (view.getUint32(36, true) !== message.length - SEALED_HEADER) return null;
  return view.getBigUint64(44, true);
}

/** Opens messages sealed with one key; null for one that was changed. */
export function smb3Opener(key: Uint8Array): (message: Uint8Array) => Promise<Uint8Array | null> {
  const imported = cipher(key, "decrypt");
  return async (message) => {
    const sealed = own(concatBytes(message.subarray(SEALED_HEADER), message.subarray(4, 20)));
    const ready = await imported;
    try {
      return new Uint8Array(
        await crypto.subtle.decrypt(
          {
            name: "AES-GCM",
            iv: message.slice(COVERED_FROM, COVERED_FROM + NONCE),
            additionalData: message.slice(COVERED_FROM, SEALED_HEADER),
          },
          ready,
          sealed,
        ),
      );
    } catch {
      return null;
    }
  };
}
