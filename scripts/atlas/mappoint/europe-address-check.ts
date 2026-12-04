// bun scripts/atlas/mappoint/europe-address-check.ts <EUR MAD dir> [country geoid]
// Check the join without making a disc. Keep only part lengths, one country's
// cells at a time. Counting unresolved pieces is important: each country's
// body index consumes its whole NP grid, including the unresolved pieces.
import { join } from "node:path";
import { openModernStreams } from "./modern.ts";
import { countryAddresses } from "./europe-address.ts";
import { readCodebook, readDirectory, readGeometryCell, readLookup, readTypes } from "./mad.ts";
const [dir, filter] = process.argv.slice(2);
if (!dir) throw new Error("Expected directory with EUR_CD.mad and EUR_HD.mad");
const stream = openModernStreams(dir, "EUR");
const types = readTypes(stream("PDCAttribute"));
const grid = stream("GeoGemGrid"),
  book = readCodebook(grid),
  lookup = readLookup(stream("GeoGemLookup"));
const directory = readDirectory(Bun.mmap(join(dir, "EUR_CD.mad")).subarray(0, 65536));
for (const { name } of directory.streams) {
  if (!name.startsWith("GeoStCountryData")) continue;
  const id = name.slice(-4);
  if (filter && filter !== id) continue;
  const cells = new Map<number, Map<number, number[]>>();
  let total = 0,
    matched = 0;
  for (const { cell, geometry, row } of countryAddresses(stream, id).runs()) {
    total++;
    let parts = cells.get(cell);
    if (!parts) {
      parts = new Map();
      cells.set(cell, parts);
      const block = lookup.cells.get(cell);
      if (block)
        for (const p of readGeometryCell(
          book,
          types,
          grid.subarray(block.offset, block.offset + block.size),
        ).parts) {
          const key = p.object * 65536 + p.sub;
          const lengths = parts.get(key) ?? [];
          lengths.push(p.xy.length / 2);
          parts.set(key, lengths);
        }
    }
    const vertices = parts.get(geometry.object * 65536 + geometry.sub)?.[row.part];
    if (vertices !== undefined && row.count >= 2 && row.first + row.count <= vertices) matched++;
  }
  console.log(JSON.stringify({ id, matched, total }));
}
