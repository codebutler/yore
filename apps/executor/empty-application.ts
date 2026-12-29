import { appleDouble } from "../../sdk/system/files/classic-mac.ts";

/** An application with a type and nothing in it: an AppleDouble file whose
 *  resource fork is an empty map. */
export function emptyApplication(): Uint8Array {
  const rsrc = new Uint8Array(16 + 30);
  const view = new DataView(rsrc.buffer);
  const map = 16;
  for (const at of [0, map]) {
    view.setUint32(at, 16); // where the data starts,
    view.setUint32(at + 4, 16); // and the map;
    view.setUint32(at + 12, 30); // no data, and the map's length
  }
  view.setUint16(map + 24, 28); // the type list
  view.setUint16(map + 26, 30); // the name list
  view.setUint16(map + 28, 0xffff); // one less than no types
  return appleDouble({ macType: "APPL", macCreator: "????", rsrc });
}
