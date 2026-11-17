// The vendored v2.7.1 player kept each 1 KiB cartridge disk in localStorage
// using this base-85 alphabet. Decode it once when moving disks to the VFS.
const ALPHABET =
  "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.-:+=^!/*?&<>()[]{}@%$#";

export function decodeLegacyWasm4Disk(encoded: string): Uint8Array | null {
  if (encoded.length % 5 !== 0 || encoded.length > 1280) return null;
  const output = new Uint8Array((encoded.length / 5) * 4);
  for (let offset = 0; offset < encoded.length; offset += 5) {
    let value = 0;
    for (let index = 0; index < 5; index++) {
      const character = encoded[offset + index];
      if (character === undefined) return null;
      const digit = ALPHABET.indexOf(character);
      if (digit < 0) return null;
      value = value * 85 + digit;
    }
    if (value > 0xffff_ffff) return null;
    const at = (offset / 5) * 4;
    output[at] = (value >>> 24) & 255;
    output[at + 1] = (value >>> 16) & 255;
    output[at + 2] = (value >>> 8) & 255;
    output[at + 3] = value & 255;
  }
  return output;
}
