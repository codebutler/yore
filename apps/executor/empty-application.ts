/** An application with a type and nothing in it: an AppleDouble file whose
 *  resource fork is an empty map. */
export function emptyApplication(): Uint8Array {
  const [header, info, fork] = [26 + 2 * 12, 32, 16 + 30];
  const bytes = new Uint8Array(header + info + fork);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x00051607);
  view.setUint32(4, 0x00020000);
  view.setUint16(24, 2);
  for (const [at, value] of [9, header, info, 2, header + info, fork].entries())
    view.setUint32(26 + 4 * at, value);
  bytes.set(new TextEncoder().encode("APPL????"), header);
  const map = header + info + 16;
  for (const at of [header + info, map]) {
    view.setUint32(at, 16); // where the data starts,
    view.setUint32(at + 4, 16); // and the map;
    view.setUint32(at + 12, 30); // no data, and the map's length
  }
  view.setUint16(map + 24, 28); // the type list
  view.setUint16(map + 26, 30); // the name list
  view.setUint16(map + 28, 0xffff); // one less than no types
  return bytes;
}
