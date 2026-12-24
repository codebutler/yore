// A keyring's file as libsecret writes it, for the tests: one from oo7's own
// (client/fixtures/default.keyring, MIT), whose password there is "test".
import { createHmac, pbkdf2Sync } from "node:crypto";

const SAMPLE = `
R25vbWVLZXlyaW5nCg0ACgEAIAAAAIn37F3PKQJy4T00z2mT3XTzfavxjgun/JQkkU+qa89PoIYB
AMjMD2YAAAAAAQAAAHhkZzpzY2hlbWEArSLqlvhVNHSr2T9CvnTTaWLgCwiMqY/uKSTT5rCmmKUL
LBWFUZnEDY+Qchox4mtnvl3N/VPzIXxhc2WKoDPbWiDFyG48j95DpSjiuAF2OphhEAHrjqh9EwT/
dhbPAzePSnfFZS+ZYVz+L/VosOw6AUI24DIbmWN8I4AkF6mZyzPCYiUhiiryACbM23zb2li02jwt
niQ=`;
const SALT = [22, 54] as const;
const ITERATIONS = 100_000;
const MODIFIED = 58;
const SEALED = [115, 227] as const;
const MAC = 32;

/** Two with other passwords or times are two states of one keyring. What is in
 *  it cannot be read with another password than "test", which nobody here does:
 *  whether a password is the right one is told by the last bytes. */
export function sampleKeyring(password = "test", savedAt = 1_700_000_000): Buffer {
  const bytes = Buffer.from(SAMPLE, "base64");
  bytes.writeBigUInt64LE(BigInt(savedAt), MODIFIED);
  if (password === "test") return bytes;
  const key = pbkdf2Sync(password, bytes.subarray(...SALT), ITERATIONS, 16, "sha256");
  const sealed = bytes.subarray(...SEALED);
  createHmac("sha256", key)
    .update(sealed.subarray(0, -MAC))
    .digest()
    .copy(sealed, sealed.length - MAC);
  return bytes;
}
