// nix-base32.js — Nix's base32 hash encoding (#74, docs/linux.md §3, Phase E/N2).
//
// This is the *real* Nix scheme, byte-for-byte compatible with `nix-hash
// --to-base32` and the hashes in `.narinfo` files / store paths — not the
// MSB-first convenience scheme nix-store.js uses for its self-seeded paths.
// The substituter (nix-substitute.js) needs the real one to verify a NAR's
// `NarHash:` against bytes fetched from a binary cache.
//
// Faithful port of Nix's `printHash32`/`parseHash32` (libutil/hash.cc): the
// digest is treated as a little-endian bit string and emitted 5 bits at a
// time, most-significant group first. Alphabet is RFC-4648 base32 minus the
// ambiguous letters e/o/t/u. Pure + dependency-light (no crypto, no DOM) so it
// loads headless under `bun test`.

const ALPHABET = "0123456789abcdfghijklmnpqrsvwxyz"; // Nix nixbase32 (omits e,o,t,u)
const REV = (() => {
  const r = new Int8Array(128).fill(-1);
  for (let i = 0; i < ALPHABET.length; i++) r[ALPHABET.charCodeAt(i)] = i;
  return r;
})();

/** Encoded length (chars) for an N-byte digest — ceil(N*8 / 5). */
export function encodedLen(nBytes) {
  return Math.floor((nBytes * 8 - 1) / 5) + 1;
}

/**
 * Encode a digest to Nix base32.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function nixBase32Encode(bytes) {
  const n = bytes.length;
  const len = encodedLen(n);
  let out = "";
  for (let k = len - 1; k >= 0; k--) {
    const b = k * 5;
    const i = b >> 3; // byte index = floor(b/8)
    const j = b & 7; // bit offset within the byte
    const c = (bytes[i] >> j) | (i >= n - 1 ? 0 : (bytes[i + 1] << (8 - j)) & 0xff);
    out += ALPHABET[c & 0x1f];
  }
  return out;
}

/**
 * Decode a Nix base32 string back to an N-byte digest (default 32 = SHA-256).
 * Inverse of nixBase32Encode; throws on a non-alphabet character.
 * @param {string} str
 * @param {number} [nBytes=32]
 * @returns {Uint8Array}
 */
export function nixBase32Decode(str, nBytes = 32) {
  const out = new Uint8Array(nBytes);
  const len = str.length;
  for (let p = 0; p < len; p++) {
    const code = str.charCodeAt(p);
    const v = code < 128 ? REV[code] : -1;
    if (v < 0) throw new Error("nixBase32Decode: bad character " + JSON.stringify(str[p]));
    const k = len - 1 - p;
    const b = k * 5;
    const i = b >> 3;
    const j = b & 7;
    out[i] |= (v << j) & 0xff;
    if (i < nBytes - 1) out[i + 1] |= v >> (8 - j);
  }
  return out;
}
