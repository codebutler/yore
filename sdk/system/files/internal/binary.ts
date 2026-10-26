/** Cheap content hint for previews and routing. Call with a bounded prefix. */
export function looksBinary(bytes: Uint8Array): boolean {
  if (!bytes.length) return false;
  let controls = 0;
  for (const byte of bytes) {
    if (byte === 0) return true;
    if (byte < 0x20 && byte !== 9 && byte !== 10 && byte !== 12 && byte !== 13) controls++;
  }
  return controls / bytes.length > 0.03;
}
