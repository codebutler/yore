// cb6-addr.ts — identity-namespaced pubkey ↔ IPv6 under the cb6 sink prefix.
// Pure leaf: no DOM/network. Golden vectors in cb6-addr.test.ts freeze the
// layout below — do not change once guests bookmark literals.
//
// IPv6 layout (16 bytes, network order):
//   [0..6)  fd cb 00 00 00 09     — CB6_PREFIX /48
//   [6..8)  identity u16 BE       — e.g. IDENTITY_NET_FS = 0x0001
//   [8..16) first 8 bytes of key  — truncated embed (H2); full key lives in DNS
//
// DNS carries the full 32-hex key (`name-<fullkey>.surf.internal`); the v6
// embed is a compact handle verified with matches() on accept.

import { formatIp, parseIpv6Text } from "./wan/codecs.ts";

/** Textual prefix for the cb6 overlay sink (divert + terminate; never wan0). */
export const CB6_PREFIX = "fdcb:0000:0009::/48";

/** First 6 bytes of every cb6 address. */
export const CB6_PREFIX_BYTES = Uint8Array.of(0xfd, 0xcb, 0x00, 0x00, 0x00, 0x09);

/** Identity family string used in manifests / APIs. */
export const IDENTITY_NET_FS = "net-fs";

/** Numeric identity+version field for net-fs (big-endian in the address). */
export const IDENTITY_NET_FS_CODE = 0x0001;

const IDENTITY_CODES: Record<string, number> = {
  [IDENTITY_NET_FS]: IDENTITY_NET_FS_CODE,
};

const CODE_TO_IDENTITY: Record<number, string> = {
  [IDENTITY_NET_FS_CODE]: IDENTITY_NET_FS,
};

/** 32 hex chars → 16 raw bytes. */
export function pubkeyToBytes(pubkeyHex: string): Uint8Array {
  const hex = normalizePubkeyHex(pubkeyHex);
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** Lowercase 32-hex; throws on bad input. */
export function normalizePubkeyHex(pubkeyHex: string): string {
  const hex = String(pubkeyHex || "")
    .trim()
    .toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) {
    throw new Error(`cb6-addr: pubkey must be 32 hex chars, got ${JSON.stringify(pubkeyHex)}`);
  }
  return hex;
}

function identityCode(identity: string): number {
  const code = IDENTITY_CODES[identity];
  if (code == null) throw new Error(`cb6-addr: unknown identity ${JSON.stringify(identity)}`);
  return code;
}

/** True if `addr` (text or 16 bytes) lies in fdcb:0000:0009::/48. */
export function isCb6Address(addr: string | Uint8Array): boolean {
  const bytes = typeof addr === "string" ? tryParseIp6(addr) : addr;
  if (!bytes || bytes.length !== 16) return false;
  for (let i = 0; i < 6; i++) {
    if (bytes[i] !== CB6_PREFIX_BYTES[i]) return false;
  }
  return true;
}

function tryParseIp6(text: string): Uint8Array | null {
  try {
    return parseIpv6Text(text);
  } catch {
    return null;
  }
}

/**
 * Map (identity, pubkeyHex) → compressed IPv6 string under the cb6 /48.
 */
export function toIpv6(identity: string, pubkeyHex: string): string {
  const code = identityCode(identity);
  const key = pubkeyToBytes(pubkeyHex);
  const out = new Uint8Array(16);
  out.set(CB6_PREFIX_BYTES, 0);
  out[6] = (code >> 8) & 0xff;
  out[7] = code & 0xff;
  out.set(key.subarray(0, 8), 8);
  return formatIp(out);
}

export interface Cb6Decoded {
  identity: string;
  /** First 16 hex chars of the pubkey (embedded IID material). */
  pubkeyHint: string;
  /** Raw 16-byte address. */
  bytes: Uint8Array;
}

/**
 * Decode a cb6 address. Returns null outside the prefix or on unknown identity.
 */
export function fromIpv6(addr: string | Uint8Array): Cb6Decoded | null {
  const bytes = typeof addr === "string" ? tryParseIp6(addr) : new Uint8Array(addr);
  if (!bytes || !isCb6Address(bytes)) return null;
  const code = (bytes[6] << 8) | bytes[7];
  const identity = CODE_TO_IDENTITY[code];
  if (!identity) return null;
  let hint = "";
  for (let i = 8; i < 16; i++) hint += bytes[i]!.toString(16).padStart(2, "0");
  return { identity, pubkeyHint: hint, bytes };
}

/**
 * True iff toIpv6(identity, pubkeyHex) equals addr (any textual form).
 * Use after resolving the full key (e.g. from a DNS label).
 */
export function matches(identity: string, pubkeyHex: string, addr: string | Uint8Array): boolean {
  let expected: string;
  try {
    expected = toIpv6(identity, pubkeyHex);
  } catch {
    return false;
  }
  const got = typeof addr === "string" ? tryParseIp6(addr) : addr;
  if (!got) return false;
  try {
    return formatIp(got) === expected || bytesEqual(got, parseIpv6Text(expected));
  } catch {
    return false;
  }
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Parse DNS label forms into a full pubkey, or null. */
export function pubkeyFromDnsLabel(label: string): string | null {
  const s = String(label || "")
    .trim()
    .toLowerCase();
  // `<32hex>.pk` handled by caller stripping zone; here just the left-most label(s).
  // Forms: `{display}-{32hex}` or `{32hex}` (when under `.pk.` zone parent).
  const m = /(?:^|-)([0-9a-f]{32})$/.exec(s);
  if (m) return m[1]!;
  if (/^[0-9a-f]{32}$/.test(s)) return s;
  return null;
}
