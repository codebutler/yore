// The expanded (30-column) NP grid. The body dictionary groups consecutive
// rows by name, level-9 cell, then geometry from the country's six-byte table.
import {
  CellBits,
  MadError,
  readCodebook,
  readLookup,
  readNameList97,
  readStreetNames,
  section,
  u32Column,
  type Codebook,
} from "./mad.ts";

interface Side {
  from: number;
  to: number;
  town: number;
  postcode: number;
}
export interface EuropePiece {
  part: number;
  first: number;
  count: number;
  left: Side;
  right: Side;
}

export function europePieces(book: Codebook, bytes: Uint8Array): EuropePiece[] {
  if (book.descriptors.length !== 30) throw new MadError("Expected expanded street pieces");
  const bits = new CellBits(bytes);
  const col = (k: number, n: number) => section(book, bits, k, n).values;
  const n = col(0, 1)[0] ?? 0;
  const part = col(1, n),
    first = col(2, n),
    count = col(3, n);
  // Prefix, type, suffix; the drawn road labels already include them.
  for (let k = 4; k <= 6; k++) col(k, n);
  const hundreds = col(7, n),
    units = col(8, n),
    end = col(9, n),
    endUnits = col(10, n);
  const town = col(11, n);
  col(12, n);
  col(13, n);
  const postcode = u32Column(book, bits, 14, n);
  const other = col(18, n);
  const absent = 0xfa00;
  let m = 0;
  for (const x of other) if (x !== absent) m++;
  const extra = (k: number) => (m ? col(k, m) : new Uint16Array());
  const units2 = extra(19),
    end2 = extra(20),
    endUnits2 = extra(21);
  const town2 = col(22, n);
  col(23, n);
  col(24, n);
  const postcode2 = u32Column(book, bits, 25, n);
  col(29, n);
  if (bits.pos > bits.bits || bits.pos <= bits.bits - 32)
    throw new MadError("Invalid expanded street-piece length");
  const delta = (x: number) => (x & 1 ? -(x >>> 1) : x >>> 1);
  const rows: EuropePiece[] = [];
  let j = 0;
  for (let i = 0; i < n; i++) {
    const h = hundreds[i] ?? 0;
    const from = h * 100 + ((units[i] ?? 0) & 255);
    const to = (h + delta(end[i] ?? 0)) * 100 + ((endUnits[i] ?? 0) & 255);
    let rFrom = from,
      rTo = to;
    if (other[i] !== absent) {
      rFrom = (h + delta(other[i] ?? 0)) * 100 + ((units2[j] ?? 0) & 255);
      rTo = (Math.trunc(rFrom / 100) + delta(end2[j] ?? 0)) * 100 + ((endUnits2[j] ?? 0) & 255);
      j++;
    } else if ((from || to) && (from & 1) === (to & 1)) {
      const d = from & 1 ? -1 : 1;
      rFrom += d;
      rTo += d;
    }
    rows.push({
      part: part[i] ?? 0,
      first: first[i] ?? 0,
      count: count[i] ?? 0,
      left: { from, to, town: town[i] ?? 0, postcode: postcode[i] ?? 0 },
      right: {
        from: rFrom,
        to: rTo,
        town: town2[i] === absent ? (town[i] ?? 0) : (town2[i] ?? 0),
        postcode: postcode2[i] === 0xffffffff ? (postcode[i] ?? 0) : (postcode2[i] ?? 0),
      },
    });
  }
  return rows;
}

export function countryAddresses(stream: (name: string) => Uint8Array, id: string) {
  const bytes = stream("GeoStCountryData" + id);
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (i: number) => v.getUint32(i, true);
  if (u32(8) % 6) throw new MadError("Incomplete address geometry table");
  const geometries: Array<{ object: number; sub: number }> = [];
  for (let i = 0; i < u32(8); i += 6) {
    const off = u32(4) + i;
    geometries.push({ object: u32(off), sub: v.getUint16(off + 4, true) });
  }
  const names = (off: number, payload: boolean | "u32") =>
    u32(off) ? readNameList97(bytes, u32(off), payload).names : [];
  const towns = names(12, "u32"),
    postcodes = names(36, false);
  const grid = (kind: string) => {
    const bytes = stream("GeoStreet" + kind + "Grid" + id);
    const book = readCodebook(bytes);
    return { bytes, book, blocks: readLookup(stream("GeoStreet" + kind + "Lookup" + id)).blocks };
  };
  const body = grid("Body"),
    np = grid("NP");
  function* runs(keep?: (cell: number) => boolean) {
    let block = 0,
      i = 0,
      rows: EuropePiece[] = [];
    for (const z of body.blocks) {
      for (const { name, cells } of readStreetNames(
        body.book,
        body.bytes.subarray(z.offset, z.offset + z.size),
      )) {
        for (const { cell, refs } of cells) {
          const wanted = !keep || keep(cell);
          for (const [g, n] of refs) {
            const geometry = geometries[g];
            if (!geometry) throw new MadError("Unknown European address geometry");
            for (let j = 0; j < n; j++) {
              if (i === rows.length) {
                const z = np.blocks[block++];
                if (!z) throw new MadError("European name index exceeds NP grid");
                rows = europePieces(np.book, np.bytes.subarray(z.offset, z.offset + z.size));
                i = 0;
              }
              const row = rows[i++];
              if (!row) throw new MadError("Missing European street piece");
              if (wanted) yield { cell, geometry, row, name };
            }
          }
        }
      }
    }
    if (block !== np.blocks.length || i !== rows.length)
      throw new MadError("Unreferenced European street pieces");
  }
  return { runs, towns, postcodes };
}
