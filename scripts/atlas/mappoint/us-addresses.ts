// Walk the US name dictionary and the compact NP grid in their common order.
// Each GeoStreetBody pair selects a geometry and consumes consecutive NP rows.
// Both streams must finish together, including when building a regional slice.
import {
  MadError,
  readLookup,
  readCodebook,
  readUSStreetPieces,
  readStreetNames,
  readUSStreetCountry,
  type USStreetPiece,
} from "./mad.ts";

export function usAddresses(stream: (name: string) => Uint8Array) {
  const country = readUSStreetCountry(stream("GeoStCountryData00f4"));
  function grid(kind: string) {
    const bytes = stream("GeoStreet" + kind + "Grid00f4");
    const book = readCodebook(bytes);
    const blocks = readLookup(stream("GeoStreet" + kind + "Lookup00f4")).blocks;
    return { book, blocks, bytes };
  }
  const body = grid("Body"),
    np = grid("NP");
  function* runs(keep?: (cell: number) => boolean) {
    let block = 0,
      i = 0;
    let rows: USStreetPiece[] = [];
    for (const b of body.blocks) {
      const names = readStreetNames(body.book, body.bytes.subarray(b.offset, b.offset + b.size));
      for (const { name, cells } of names)
        for (const { cell, refs } of cells) {
          const wanted = !keep || keep(cell);
          for (const [geometry, count] of refs) {
            if (!country.geometries[geometry]) throw new MadError("unknown US address geometry");
            for (let j = 0; j < count; j++) {
              if (i === rows.length) {
                const z = np.blocks[block++];
                if (!z) throw new MadError("US name index runs past the house-number grid");
                rows = readUSStreetPieces(np.book, np.bytes.subarray(z.offset, z.offset + z.size));
                i = 0;
              }
              const row = rows[i++];
              if (
                !row ||
                !country.localities[row.a.locality] ||
                !country.localities[row.b.locality]
              )
                throw new MadError("US street piece has no locality record");
              if (wanted) yield { name, cell, geometry, row };
            }
          }
        }
    }
    if (i !== rows.length || block !== np.blocks.length)
      throw new MadError("unreferenced US street pieces");
  }
  return { country, runs };
}
