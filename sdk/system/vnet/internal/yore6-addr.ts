import { requiredValue as checkedInvariant } from "../../../platform/required-value.ts";
import { propertyAt } from "../../../std/record.ts";
// yore6-addr.ts — identity-namespaced pubkey ↔ IPv6 under the yore6 sink prefix.
// Pure leaf: no DOM/network. Golden vectors in yore6-addr.test.ts freeze the
// layout below — do not change once guests bookmark literals.
//
// IPv6 layout (16 bytes, network order):
//   [0..6)  fd cb 00 00 00 09     — YORE6_PREFIX /48
//   [6..8)  identity u16 BE       — IDENTITY_YORE = 0x0002
//   [8..16) first 8 bytes of key  — truncated embed (H2); full key lives in DNS
//
// DNS carries the full key as split labels (`name-<32>.<32>.yore.internal`) —
// a 64-hex key does not fit one 63-char label. The v6 embed is a compact
// handle verified with matches() on accept.

import { formatIp, parseIpv6Text } from "./wan/codecs.ts";

/** Textual prefix for the yore6 overlay sink (divert + terminate; never wan0). */
export const YORE6_PREFIX = "fdcb:0000:0009::/48";

/** First 6 bytes of every yore6 address. */
export const YORE6_PREFIX_BYTES = Uint8Array.of(0xfd, 0xcb, 0x00, 0x00, 0x00, 0x09);

/**
 * The system desktop identity family: the Nostr secp256k1 x-only pubkey from
 * sdk/system/identity.ts (64-hex). One key addresses the whole machine — file sharing,
 * Surf, Remote Shell and presence all announce this one.
 *
 * Code 0x0001 is RETIRED and must never be reassigned: it was `net-fs`, a
 * separate 16-byte random per-instance id that predated unification. Guests
 * may still hold literals under it, and they must fail to resolve rather than
 * silently land on a different machine.
 */
export const IDENTITY_YORE = "yore";

/** Numeric identity+version field for yore (big-endian in the address). */
export const IDENTITY_YORE_CODE = 0x0002;

const IDENTITY_CODES: Record<string, number> = {
  [IDENTITY_YORE]: IDENTITY_YORE_CODE,
};

const CODE_TO_IDENTITY: Record<number, string> = {
  [IDENTITY_YORE_CODE]: IDENTITY_YORE,
};

/** Expected hex length for an identity family (yore=64). */
export function pubkeyHexLen(identity: string): 32 | 64 {
  if (identity === IDENTITY_YORE) return 64;
  throw new Error(`yore6-addr: unknown identity ${JSON.stringify(identity)}`);
}

/** Hex pubkey → raw bytes (16 for 32-hex, 32 for 64-hex). */
export function pubkeyToBytes(pubkeyHex: string): Uint8Array {
  const hex = normalizePubkeyHex(pubkeyHex);
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * Lowercase hex pubkey. Accepts 32-hex (net-fs) or 64-hex (buzz/Nostr).
 * Pass `len` to require an exact length.
 */
export function normalizePubkeyHex(pubkeyHex: string, len?: 32 | 64): string {
  const hex = (pubkeyHex || "").trim().toLowerCase();
  if (len === 32 || len === 64) {
    if (!new RegExp(`^[0-9a-f]{${String(len)}}$`).test(hex)) {
      throw new Error(
        `yore6-addr: pubkey must be ${String(len)} hex chars, got ${JSON.stringify(pubkeyHex)}`,
      );
    }
    return hex;
  }
  if (!/^[0-9a-f]{32}$/.test(hex) && !/^[0-9a-f]{64}$/.test(hex)) {
    throw new Error(
      `yore6-addr: pubkey must be 32 or 64 hex chars, got ${JSON.stringify(pubkeyHex)}`,
    );
  }
  return hex;
}

/** Normalize a pubkey for a specific identity family. */
export function normalizeIdentityPubkey(identity: string, pubkeyHex: string): string {
  return normalizePubkeyHex(pubkeyHex, pubkeyHexLen(identity));
}

function identityCode(identity: string): number {
  const code = propertyAt(IDENTITY_CODES, identity);
  if (code == null) throw new Error(`yore6-addr: unknown identity ${JSON.stringify(identity)}`);
  return code;
}

/** True if `addr` (text or 16 bytes) lies in fdcb:0000:0009::/48. */
export function isYore6Address(addr: string | Uint8Array): boolean {
  const bytes = typeof addr === "string" ? tryParseIp6(addr) : addr;
  if (!bytes || bytes.length !== 16) return false;
  for (let i = 0; i < 6; i++) {
    if (bytes[i] !== YORE6_PREFIX_BYTES[i]) return false;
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
 * Map (identity, pubkeyHex) → compressed IPv6 string under the yore6 /48.
 */
export function toIpv6(identity: string, pubkeyHex: string): string {
  const code = identityCode(identity);
  const key = pubkeyToBytes(normalizeIdentityPubkey(identity, pubkeyHex));
  const out = new Uint8Array(16);
  out.set(YORE6_PREFIX_BYTES, 0);
  out[6] = (code >> 8) & 0xff;
  out[7] = code & 0xff;
  out.set(key.subarray(0, 8), 8);
  return formatIp(out);
}

export interface Yore6Decoded {
  identity: string;
  /** First 16 hex chars of the pubkey (embedded IID material). */
  pubkeyHint: string;
  /** Raw 16-byte address. */
  bytes: Uint8Array;
}

/**
 * Decode a yore6 address. Returns null outside the prefix or on unknown identity.
 */
export function fromIpv6(addr: string | Uint8Array): Yore6Decoded | null {
  const bytes = typeof addr === "string" ? tryParseIp6(addr) : new Uint8Array(addr);
  if (!bytes || !isYore6Address(bytes)) return null;
  const codeByte = bytes[6];
  const identityByte = bytes[7];
  if (codeByte === undefined || identityByte === undefined) return null;
  const code = (codeByte << 8) | identityByte;
  const identity = CODE_TO_IDENTITY[code];
  if (!identity) return null;
  let hint = "";
  for (let i = 8; i < 16; i++) {
    const byte = bytes[i];
    if (byte === undefined) return null;
    hint += byte.toString(16).padStart(2, "0");
  }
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

/**
 * Parse a single DNS label into a full pubkey, or null.
 * Forms: `{display}-{32hex}` / `{32hex}` (net-fs). 64-hex keys do not fit in
 * one DNS label (max 63) — use pubkeyFromSplitDnsRest for buzz.
 */
export function pubkeyFromDnsLabel(label: string): string | null {
  const s = (label || "").trim().toLowerCase();
  const m64 = /(?:^|-)([0-9a-f]{64})$/.exec(s);
  if (m64) return checkedInvariant(m64[1], "required m64[1]");
  const m32 = /(?:^|-)([0-9a-f]{32})$/.exec(s);
  if (m32) return checkedInvariant(m32[1], "required m32[1]");
  if (/^[0-9a-f]{64}$/.test(s) || /^[0-9a-f]{32}$/.test(s)) return s;
  return null;
}

/**
 * Parse split 64-hex DNS rest (no zone): `name-<32>.<32>`, `<32>.<32>`, or
 * `<32>.<32>.pk`. Returns full 64-hex pubkey or null.
 */
export function pubkeyFromSplitDnsRest(rest: string): string | null {
  let r = (rest || "").trim().toLowerCase();
  if (r.endsWith(".pk")) r = r.slice(0, -3);
  const parts = r.split(".");
  if (parts.length !== 2) return null;
  const [left, right] = parts;
  if (!left || !right || !/^[0-9a-f]{32}$/.test(right)) return null;
  if (/^[0-9a-f]{32}$/.test(left)) return left + right;
  const m = /-([0-9a-f]{32})$/.exec(left);
  if (m?.[1]) return m[1] + right;
  return null;
}

/** Split a 64-hex key into two 32-hex DNS labels. */
export function splitPubkeyDnsLabels(pubkeyHex: string): { a: string; b: string } {
  const hex = normalizePubkeyHex(pubkeyHex, 64);
  return { a: hex.slice(0, 32), b: hex.slice(32) };
}

// ---------------------------------------------------------------------------
// Keyed LAN block — fdcb:a000::/20. Golden vectors in yore6-addr.test.ts
// freeze this layout too — do not change once guests SLAAC under it.
//
// IPv6 layout (16 bytes, network order):
//   [0]      fd
//   [1]      cb
//   [2]      0xa0 | identity code   — high nibble tags the block, low nibble
//                                     is the identity family (0x1 net-fs,
//                                     0x2 buzz; codes >15 need a new block)
//   [3..8)   first 5 bytes (40 bits) of the pubkey
//   [8..16)  interface id           — guest-owned; zero in the prefix
// ---------------------------------------------------------------------------

/** Textual prefix for the keyed LAN block. */
export const YORE6_LAN_BLOCK = "fdcb:a000::/20";

/** Interface for a decoded keyed-LAN address. */
export interface Yore6LanDecoded {
  identity: string;
  /** First 10 hex chars (40 bits) of the pubkey (embedded prefix material). */
  keyHint40: string;
  /** The 8-byte guest-owned interface id. */
  iid: Uint8Array;
}

function lanIdentityByte(identity: string): number {
  const code = identityCode(identity);
  if (code > 0x0f) {
    throw new Error(`yore6-addr: identity code ${String(code)} does not fit the keyed LAN nibble`);
  }
  return 0xa0 | code;
}

/**
 * Derive this key's LAN /64 prefix. `bytes` is the full 16-byte address with
 * the interface id zeroed; `cidr` is the compressed `<prefix>::/64` text.
 */
export function toLanPrefix(
  identity: string,
  pubkeyHex: string,
): { bytes: Uint8Array; cidr: string } {
  const idByte = lanIdentityByte(identity);
  const key = pubkeyToBytes(normalizeIdentityPubkey(identity, pubkeyHex));
  const out = new Uint8Array(16);
  out[0] = 0xfd;
  out[1] = 0xcb;
  out[2] = idByte;
  out.set(key.subarray(0, 5), 3);
  return { bytes: out, cidr: `${formatIp(out)}/64` };
}

/** The pc's own gateway address under its keyed LAN prefix (`<prefix>::1`).
 *  Host id 1 is the conventional router IID on this /64 (same role as
 *  10.0.2.1 on IPv4) — it is not IPv6 loopback (`::1/128`), and it is not
 *  the yore6 identity /128. The PREFIX is what the key derives; the IID
 *  stays 1 so guests have a stable on-LAN router, DNS, and service target.
 */
export function hostLanAddress(identity: string, pubkeyHex: string): string {
  const { bytes } = toLanPrefix(identity, pubkeyHex);
  const out = new Uint8Array(bytes);
  out[15] = 0x01;
  return formatIp(out);
}

/** True if `addr` (text or 16 bytes) lies in fdcb:a000::/20. */
export function isKeyedLanAddress(addr: string | Uint8Array): boolean {
  const bytes = typeof addr === "string" ? tryParseIp6(addr) : addr;
  if (!bytes || bytes.length !== 16) return false;
  return (
    bytes[0] === 0xfd &&
    bytes[1] === 0xcb &&
    (checkedInvariant(bytes[2], "required bytes[2]") & 0xf0) === 0xa0
  );
}

/**
 * Decode a keyed-LAN address. Returns null outside the block or on unknown
 * identity nibble. The 40-bit hint identifies a key only via the roster/DNS —
 * never trust it alone.
 */
export function fromLanAddress(addr: string | Uint8Array): Yore6LanDecoded | null {
  const bytes = typeof addr === "string" ? tryParseIp6(addr) : new Uint8Array(addr);
  if (!bytes || !isKeyedLanAddress(bytes)) return null;
  const identity = CODE_TO_IDENTITY[checkedInvariant(bytes[2], "required bytes[2]") & 0x0f];
  if (!identity) return null;
  let hint = "";
  for (let i = 3; i < 8; i++)
    hint += checkedInvariant(bytes[i], "required bytes[i]").toString(16).padStart(2, "0");
  return { identity, keyHint40: hint, iid: bytes.slice(8, 16) };
}

/**
 * True iff `addr`'s first 8 bytes equal toLanPrefix(identity, pubkeyHex)'s.
 * REJECTION check only: two keys sharing their first 40 bits derive the same
 * /64 and both match — a mismatch proves "not this key", a match does not
 * prove "this key". Routing must carry the full DNS-selected key.
 */
export function matchesLanPrefix(
  identity: string,
  pubkeyHex: string,
  addr: string | Uint8Array,
): boolean {
  let expected: Uint8Array;
  try {
    expected = toLanPrefix(identity, pubkeyHex).bytes;
  } catch {
    return false;
  }
  const got = typeof addr === "string" ? tryParseIp6(addr) : addr;
  if (!got || got.length !== 16) return false;
  for (let i = 0; i < 8; i++) if (got[i] !== expected[i]) return false;
  return true;
}
