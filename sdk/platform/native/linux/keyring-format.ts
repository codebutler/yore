// What is in a keyring's file, as oo7 writes it (`keyrings/v1/*.keyring`,
// libsecret's format): read to its end, to tell a whole one from one that was
// cut off, and to find out whether a password opens it. Nothing is decrypted.
//
// After a header and a version it is one GVariant, `(uayutua(a{say}ay))`:
// https://docs.gtk.org/glib/gvariant-specification-1.0.html. What has no fixed
// length there ends where an offset says, and the offsets are at the end of
// what they are about, so a file that was cut off has none that fit.
import { createHmac, pbkdf2, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const HEADER = new TextEncoder().encode("GnomeKeyring\n\r\0\n");
/** Major and minor. */
const VERSION = [1, 0];
const KEY_BYTES = 16;
const IV_BYTES = 16;
const MAC_BYTES = 32;
const BLOCK_BYTES = 16;

export interface KeyringItem {
  /** What it is found by, each value hashed; in a keyring without a password,
   *  as it is. */
  readonly values: readonly Uint8Array[];
  /** Encrypted, with its start value and a hash at the end; in a keyring
   *  without a password, as it is. */
  readonly sealed: Uint8Array;
}

export interface KeyringContent {
  readonly salt: Uint8Array;
  readonly iterations: number;
  /** In seconds since 1970. */
  readonly modified: number;
  readonly items: readonly KeyringItem[];
}

class Cut extends Error {}

/** How long the offsets are in something of `length` bytes. */
const offsetBytes = (length: number) =>
  length <= 0xff ? 1 : length <= 0xffff ? 2 : length <= 0xffff_ffff ? 4 : 8;

/** A number of `size` bytes, the lowest first. */
function numberAt(bytes: Uint8Array, at: number, size: number): number {
  let value = 0;
  for (let byte = size - 1; byte >= 0; byte--) {
    const next = bytes[at + byte];
    if (next === undefined) throw new Cut();
    value = value * 256 + next;
  }
  return value;
}

/** The two parts of a pair whose first has no fixed length. */
function pairIn(bytes: Uint8Array): readonly [Uint8Array, Uint8Array] {
  const size = offsetBytes(bytes.length);
  const last = bytes.length - size;
  const end = numberAt(bytes, last, size);
  if (end > last) throw new Cut();
  return [bytes.subarray(0, end), bytes.subarray(end, last)];
}

/** What is in a list whose items have no fixed length. */
function listIn(bytes: Uint8Array): Uint8Array[] {
  if (!bytes.length) return [];
  const size = offsetBytes(bytes.length);
  // The last item ends where the offsets begin.
  const offsets = numberAt(bytes, bytes.length - size, size);
  if (offsets >= bytes.length || (bytes.length - offsets) % size) throw new Cut();
  const items: Uint8Array[] = [];
  let start = 0;
  for (let at = offsets; at < bytes.length; at += size) {
    const end = numberAt(bytes, at, size);
    if (end < start || end > offsets) throw new Cut();
    items.push(bytes.subarray(start, end));
    start = end;
  }
  return items;
}

const aligned = (at: number, to: number) => Math.ceil(at / to) * to;

function contentOf(data: Uint8Array): KeyringContent {
  const size = offsetBytes(data.length);
  const last = data.length - size;
  const saltEnd = numberAt(data, last, size);
  const salt = data.subarray(4, saltEnd);
  if (saltEnd > last || salt.length !== numberAt(data, 0, 4)) throw new Cut();
  const iterations = aligned(saltEnd, 4);
  const modified = aligned(iterations + 4, 8);
  // After it: how often the file was written.
  const items = modified + 8 + 4;
  if (items > last) throw new Cut();
  return {
    salt,
    iterations: numberAt(data, iterations, 4),
    modified: numberAt(data, modified, 8),
    items: listIn(data.subarray(items, last)).map((item) => {
      const [attributes, sealed] = pairIn(item);
      return { values: listIn(attributes).map((each) => pairIn(each)[1]), sealed };
    }),
  };
}

const isZero = (bytes: Uint8Array) => bytes.every((byte) => byte === 0);

/** Whether a part of what is encrypted was never written, which leaves zeros
 *  there. Nothing encrypted has a block of them. */
const hasHole = ({ salt, items }: KeyringContent): boolean =>
  isZero(salt) ||
  items.some(({ sealed }) => {
    for (let at = 0; at < sealed.length; at += BLOCK_BYTES)
      if (isZero(sealed.subarray(at, at + BLOCK_BYTES))) return true;
    return false;
  });

/** What a keyring's file holds. "broken" when it is empty, cut off, has a part
 *  that was not written, or is something else; "unknown" for a version that is
 *  not known here, which may be whole. What else is wrong with it only its
 *  password would tell (`opensKeyring`). */
export function readKeyring(bytes: Uint8Array): KeyringContent | "broken" | "unknown" {
  if (!HEADER.every((byte, at) => bytes[at] === byte)) return "broken";
  const version = bytes.subarray(HEADER.length, HEADER.length + VERSION.length);
  if (version.length < VERSION.length) return "broken";
  if (!VERSION.every((byte, at) => version[at] === byte))
    return isZero(bytes.subarray(HEADER.length)) ? "broken" : "unknown";
  try {
    const content = contentOf(bytes.subarray(HEADER.length + VERSION.length));
    return isSealed(content) && hasHole(content) ? "broken" : content;
  } catch (error) {
    if (error instanceof Cut) return "broken";
    throw error;
  }
}

/** Whether all in it is encrypted: a keyring without a password holds the
 *  passwords as they are. */
export const isSealed = ({ items }: KeyringContent): boolean =>
  items.every(
    ({ values, sealed }) =>
      values.every(({ length }) => length === MAC_BYTES) &&
      sealed.length >= BLOCK_BYTES + IV_BYTES + MAC_BYTES &&
      (sealed.length - IV_BYTES - MAC_BYTES) % BLOCK_BYTES === 0,
  );

/** Whether `password` opens it. Any opens one that holds nothing. */
export async function opensKeyring(
  { salt, iterations, items }: KeyringContent,
  password: Uint8Array,
): Promise<boolean> {
  if (!items.length) return true;
  const key = await promisify(pbkdf2)(password, salt, iterations, KEY_BYTES, "sha256");
  try {
    return items.some(({ sealed }) => {
      const at = sealed.length - MAC_BYTES;
      if (at < 0) return false;
      const hash = createHmac("sha256", key).update(sealed.subarray(0, at)).digest();
      return timingSafeEqual(hash, sealed.subarray(at));
    });
  } finally {
    key.fill(0);
  }
}
