// Pure ROM helpers for the Tama app — a bun-testable leaf (no DOM, no
// storage). The Tamagotchi P1 program ROM ("tama.b") is copyrighted and
// user-supplied; these helpers size-check a candidate dump and hash it so
// the store can warn when it isn't the known-good P1 image.

/** The canonical P1 dump: 6144 12-bit words as big-endian byte pairs. */
export const ROM_BYTES = 12288;

/** SHA-1 of the known-good tama.b (same checksum tamagotchi-p1-web pins). */
export const ROM_SHA1 = "4b4979cf92dc9d2fb6d7295a38f209f3da144f72";

/** Wasm-side buffer capacity (vendor/tamalib/tama_wasm.c ROM_BYTES_MAX). */
export const ROM_BYTES_MAX = 16384;

/** Loose shape check — enough bytes to be a program, fits the wasm buffer.
 *  Exact-size and hash mismatches are soft warnings, not hard failures
 *  (regional/other dumps exist); an implausible file is rejected outright. */
export function plausibleRomSize(byteLength: number): boolean {
  return byteLength >= 512 && byteLength <= ROM_BYTES_MAX && byteLength % 2 === 0;
}

export async function sha1Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-1", bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** True when the dump matches the known-good P1 ROM exactly. */
export async function isKnownRom(bytes: Uint8Array): Promise<boolean> {
  return bytes.byteLength === ROM_BYTES && (await sha1Hex(bytes)) === ROM_SHA1;
}
