// Pure sha256 verification for downloaded package bytes. Uses Web Crypto
// (available in the browser and under bun), so this module imports cleanly
// headless.

/** @param {Uint8Array|ArrayBuffer} bytes */
export async function sha256Hex(bytes) {
  const bufRaw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    /** @type {BufferSource} */ (/** @type {any} */ (bufRaw)),
  );
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * @param {Uint8Array|ArrayBuffer} bytes
 * @param {string} expectedHex
 */
export async function verifyBytes(bytes, expectedHex) {
  return (await sha256Hex(bytes)) === String(expectedHex).toLowerCase();
}
