// MacBinary I/II — the classic Mac single-file interchange container
// (the `.bin` downloads Macintosh Garden serves): a 128-byte header
// carrying the Mac filename, type/creator OSTypes, and Finder flags,
// followed by the data fork and then the resource fork, each padded to a
// 128-byte boundary. The ONE Mac container pc parses — it's genuinely
// single-file, so it folds to one VFS record with no sibling semantics
// (docs/classic-mac-vfs-plugin-plan.md).
//
// Pure leaf module — no DOM, no VFS imports — bun-tested with fixtures
// built by its own encoder (we control every byte, same posture as the
// ISO builder). References: the MacBinary II standard (Peter N Lewis,
// 1987) as mirrored in macbinary.js / macutils' documentation.

export interface MacBinaryHeader {
  /** Mac filename from the header's pascal string (1–63 chars). */
  name: string;
  /** Four-char type code, e.g. "APPL". */
  type: string;
  /** Four-char creator code, e.g. "ttxt". */
  creator: string;
  /** Combined Finder flags (high byte @73, MBII low byte @101). */
  finderFlags: number;
  dataLength: number;
  rsrcLength: number;
  /** Byte offsets of the two forks within the container. */
  dataOffset: number;
  rsrcOffset: number;
  /** True when the MacBinary II CRC validated (I has no CRC). */
  crcValid: boolean;
}

const HEADER_LEN = 128;

function byteAt(bytes: Uint8Array, offset: number): number {
  const byte = bytes[offset];
  if (byte === undefined) throw new RangeError(`MacBinary byte ${String(offset)} is missing`);
  return byte;
}

// CRC-16/XMODEM (poly 0x1021, init 0), as MacBinary II specifies for
// header bytes 0..123.
export function crc16xmodem(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let crc = 0;
  for (let i = start; i < end; i++) {
    crc ^= byteAt(bytes, i) << 8;
    for (let b = 0; b < 8; b++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function pad128(n: number): number {
  return Math.ceil(n / 128) * 128;
}

function fourCC(bytes: Uint8Array, off: number): string {
  return String.fromCharCode(
    byteAt(bytes, off),
    byteAt(bytes, off + 1),
    byteAt(bytes, off + 2),
    byteAt(bytes, off + 3),
  );
}

// Printable-ASCII test for a four-char code — a real OSType is almost
// always plain printable ASCII; anything else is a strong "not
// MacBinary" signal for the probe.
function printableFourCC(s: string): boolean {
  return /^[\x20-\x7e]{4}$/.test(s);
}

function u32(bytes: Uint8Array, off: number): number {
  return (
    ((byteAt(bytes, off) << 24) |
      (byteAt(bytes, off + 1) << 16) |
      (byteAt(bytes, off + 2) << 8) |
      byteAt(bytes, off + 3)) >>>
    0
  );
}

/**
 * Probe + parse a MacBinary I/II header. Returns null unless the bytes
 * pass the standard validation gauntlet (zero bytes at 0/74, sane name
 * length, printable OSTypes, fork lengths that fit the container).
 * `totalSize` is the full container length, used to validate fork
 * extents; pass at least the first 128 bytes in `bytes`.
 */
export function parseMacBinary(bytes: Uint8Array, totalSize: number): MacBinaryHeader | null {
  if (bytes.length < HEADER_LEN || totalSize < HEADER_LEN) return null;
  if (byteAt(bytes, 0) !== 0 || byteAt(bytes, 74) !== 0) return null;
  const nameLen = byteAt(bytes, 1);
  if (nameLen < 1 || nameLen > 63) return null;

  const type = fourCC(bytes, 65);
  const creator = fourCC(bytes, 69);
  if (!printableFourCC(type) || !printableFourCC(creator)) return null;

  const dataLength = u32(bytes, 83);
  const rsrcLength = u32(bytes, 87);
  // Fork lengths must fit the container (padding may round the tail).
  const dataOffset = HEADER_LEN;
  const rsrcOffset = HEADER_LEN + pad128(dataLength);
  if (rsrcOffset + rsrcLength > totalSize) return null;
  // Guard the degenerate "all zeros except a name" false positive.
  if (dataLength === 0 && rsrcLength === 0 && type === "\0\0\0\0") return null;

  // MacBinary II: version bytes @122/123 ≥ 129 and a CRC over 0..123.
  // MacBinary I: byte 82 must be zero and there is no CRC.
  let crcValid = false;
  const isMBII = byteAt(bytes, 122) >= 129 && byteAt(bytes, 123) >= 129;
  if (isMBII) {
    const stored = (byteAt(bytes, 124) << 8) | byteAt(bytes, 125);
    crcValid = crc16xmodem(bytes, 0, 124) === stored;
    if (!crcValid) return null;
  } else if (byteAt(bytes, 82) !== 0) {
    return null;
  }

  // Mac filenames are MacRoman; ASCII is the overwhelmingly common case
  // and non-ASCII bytes pass through as Latin-1 look-alikes — good
  // enough for a display name.
  let name = "";
  for (let i = 0; i < nameLen; i++) name += String.fromCharCode(byteAt(bytes, 2 + i));

  return {
    name,
    type,
    creator,
    finderFlags: (byteAt(bytes, 73) << 8) | byteAt(bytes, 101),
    dataLength,
    rsrcLength,
    dataOffset,
    rsrcOffset,
    crcValid,
  };
}

/**
 * Encode a MacBinary II container — the fixture builder for tests and a
 * future "save as .bin" exporter. Deterministic (dates zeroed).
 */
export function buildMacBinary(opts: {
  name: string;
  type: string;
  creator: string;
  finderFlags?: number;
  data?: Uint8Array;
  rsrc?: Uint8Array;
}): Uint8Array<ArrayBuffer> {
  const data = opts.data ?? new Uint8Array(0);
  const rsrc = opts.rsrc ?? new Uint8Array(0);
  const name = opts.name.slice(0, 63);
  const total = HEADER_LEN + pad128(data.length) + pad128(rsrc.length);
  const out = new Uint8Array(total);

  out[1] = name.length;
  for (let i = 0; i < name.length; i++) out[2 + i] = name.charCodeAt(i) & 0xff;
  for (let i = 0; i < 4; i++) {
    out[65 + i] = opts.type.charCodeAt(i) & 0xff;
    out[69 + i] = opts.creator.charCodeAt(i) & 0xff;
  }
  const flags = opts.finderFlags ?? 0;
  out[73] = (flags >> 8) & 0xff;
  out[101] = flags & 0xff;
  const putU32 = (off: number, v: number) => {
    out[off] = (v >>> 24) & 0xff;
    out[off + 1] = (v >>> 16) & 0xff;
    out[off + 2] = (v >>> 8) & 0xff;
    out[off + 3] = v & 0xff;
  };
  putU32(83, data.length);
  putU32(87, rsrc.length);
  out[122] = 129; // MBII: version to read
  out[123] = 129; // MBII: minimum version
  const crc = crc16xmodem(out, 0, 124);
  out[124] = (crc >> 8) & 0xff;
  out[125] = crc & 0xff;

  out.set(data, HEADER_LEN);
  out.set(rsrc, HEADER_LEN + pad128(data.length));
  return out;
}
