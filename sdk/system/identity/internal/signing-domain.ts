/** System credentials use this prefix so the public program signing API can
 * refuse to mint them, even when a program has a general signing grant. */
export const SYSTEM_SIGNING_PREFIX = "yore-system:";

const prefixBytes = new TextEncoder().encode(SYSTEM_SIGNING_PREFIX);

export function isSystemSigningMessage(message: Uint8Array): boolean {
  if (message.length < prefixBytes.length) return false;
  for (let i = 0; i < prefixBytes.length; i++) {
    if (message[i] !== prefixBytes[i]) return false;
  }
  return true;
}
