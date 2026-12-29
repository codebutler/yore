// The password of an event's Buzz room, as the event's file has it: sealed
// with a key made from the user's own identity. So whoever reads the file, or
// gets a copy of it, has no password, while every desktop with that identity
// has it. In memory an event has the password itself, and an invitation says
// it to the people invited (a letter is sealed for each).
//
// The same password in the same event is always the same text: two desktops
// that seal an older file each by themselves write the same file, and sync
// sees no conflict. (It tells only that two texts are of one password.)

import { bytesToHex, hexToBytes } from "../../../std/hex.ts";
import { loadOrCreate } from "../../../system/identity/internal/keys.ts";
import type { BuzzMeeting } from "./meeting.ts";

const LABEL = "yore-calendar-room-v1";
/** A nonce of 12 bytes, and at least the seal's 16. */
const SEALED = /^(?:[0-9a-f]{2}){28,}$/;

const bytes = (text: string) => new TextEncoder().encode(text);

async function keysOf(identity: Uint8Array): Promise<{ seal: CryptoKey; nonce: CryptoKey }> {
  const { subtle } = crypto;
  const from = await subtle.importKey("raw", new Uint8Array(identity), "HKDF", false, [
    "deriveBits",
  ]);
  const made = async (use: string) =>
    subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: bytes(LABEL), info: bytes(use) },
      from,
      256,
    );
  return {
    seal: await subtle.importKey("raw", await made("seal"), "AES-GCM", false, [
      "encrypt",
      "decrypt",
    ]),
    nonce: await subtle.importKey(
      "raw",
      await made("nonce"),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    ),
  };
}

/** What a seal is of: the same one in another event opens nothing. */
const whose = (event: string, room: string) => bytes(JSON.stringify([LABEL, event, room]));

export async function sealPassword(
  identity: Uint8Array,
  event: string,
  room: string,
  password: string,
): Promise<string> {
  const keys = await keysOf(identity);
  const of = bytes(JSON.stringify([event, room, password]));
  const iv = new Uint8Array(await crypto.subtle.sign("HMAC", keys.nonce, of)).slice(0, 12);
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: whose(event, room) },
    keys.seal,
    bytes(password),
  );
  return bytesToHex(iv) + bytesToHex(new Uint8Array(sealed));
}

/** The password, or null: it was sealed with another identity, or for another
 *  event. */
export async function openPassword(
  identity: Uint8Array,
  event: string,
  room: string,
  sealed: string,
): Promise<string | null> {
  if (!SEALED.test(sealed)) return null;
  const all = hexToBytes(sealed);
  const keys = await keysOf(identity);
  try {
    const password = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: all.slice(0, 12), additionalData: whose(event, room) },
      keys.seal,
      all.slice(12),
    );
    return new TextDecoder().decode(password);
  } catch {
    return null;
  }
}

interface WithRoom {
  id: string;
  meeting?: BuzzMeeting | null;
}

/** Whether an event, as its file has it, says its room's password outright, as
 *  every file did once. */
export function tellsPassword(stored: WithRoom): boolean {
  return !!stored.meeting?.password;
}

/** The event as its file is to have it. */
export async function withRoomSealed(event: WithRoom): Promise<Record<string, unknown>> {
  const { meeting } = event;
  if (!meeting) return { ...event };
  const { kind, room, password, sealed } = meeting;
  const text = password
    ? await sealPassword((await loadOrCreate()).nostrPrivKey, event.id, room, password)
    : sealed;
  return { ...event, meeting: { kind, room, ...(text ? { sealed: text } : {}) } };
}

/** The event with its room's password, from its file. One that this identity
 *  cannot open stays sealed, and its password is empty. */
export async function withRoomOpened<T extends WithRoom>(stored: T): Promise<T> {
  const { meeting } = stored;
  if (!meeting || meeting.password) return stored;
  const { kind, room, sealed } = meeting;
  if (typeof sealed !== "string") return { ...stored, meeting: { kind, room, password: "" } };
  const identity = await loadOrCreate().catch(() => null);
  const password = identity && (await openPassword(identity.nostrPrivKey, stored.id, room, sealed));
  return {
    ...stored,
    meeting: password ? { kind, room, password } : { kind, room, password: "", sealed },
  };
}
