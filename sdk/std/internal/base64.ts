// Bytes as base64 text and back, for a wire that carries only text.
export function bytesToBase64(bytes: Uint8Array): string {
  let text = "";
  // As many arguments as every engine takes in one call.
  for (let at = 0; at < bytes.length; at += 0x8000)
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

/** Throws on text that is not base64. */
export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}
