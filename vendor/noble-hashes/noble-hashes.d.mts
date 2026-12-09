// Type sibling for noble-hashes.mjs — tsc auto-discovers `.d.mts` next to `.mjs`
// imports. Declares only the surface entry.mjs re-exports.

export interface Hasher {
  readonly blockLen: number;
  readonly outputLen: number;
  (msg: Uint8Array): Uint8Array<ArrayBuffer>;
}

export declare const md5: Hasher;

export declare function hmac(
  hash: Hasher,
  key: Uint8Array,
  message: Uint8Array,
): Uint8Array<ArrayBuffer>;
