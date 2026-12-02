// Etak MAPDATA on StreetFinder discs. All integers are little-endian.
import { blast } from "../businesses/blast.ts";
import { strict as assert } from "node:assert";

function unpack(file: Buffer, pageSize: number) {
  assert.equal(file.readUInt16LE(0), 0x3f67, "packed file signature");
  const size = file.readUInt32LE(2);
  assert.equal(file.readUInt16LE(6), pageSize, "page size");
  const pages = Math.ceil(size / pageSize);
  let offset = 10 + pages * 6;
  assert.ok(offset <= file.length, "page table fits");
  const data = Buffer.alloc(size);
  for (let i = 0; i < pages; i++) {
    const entry = 8 + i * 6;
    assert.equal(file.readUInt32LE(entry), offset, "page starts at previous end");
    const end = offset + file.readUInt16LE(entry + 4);
    assert.ok(end <= file.length, "packed page fits");
    const bytes = blast(file.subarray(offset, end));
    assert.equal(bytes.length, Math.min(pageSize, size - i * pageSize), "inflated page length");
    data.set(bytes, i * pageSize);
    offset = end;
  }
  assert.equal(offset, file.length, "last packed page ends at EOF");
  return { data, pages };
}

// Index zero starts a new line. The callback receives detail-level lines only.
export type Vertex = (name: string, lon: number, lat: number, index: number) => void;

// A coordinate's low word is stored on the line. Recover its high bits from the tile origin.
function unwrap(low: number, origin: number) {
  return origin + (((low - origin + 32768) & 65535) - 32768);
}

export function verifyIndex(idx: Buffer) {
  const size = idx.readUInt16LE(6);
  assert.ok(size === 2048 || size === 4096, "index page size");
  return unpack(idx, size).pages;
}

interface LineCounts {
  lines: number;
  vertices: number;
  named: number;
}
function readLines(
  tile: Buffer,
  directory: number,
  data: Buffer,
  checkLabel: (label: number) => void,
  counts: LineCounts,
  vertex?: Vertex,
) {
  const count = tile.readUInt16LE(20);
  const start = tile.readUInt16LE(12);
  if (count) {
    assert.equal(start, directory + tile.readUInt16LE(24) * 14 + tile.readUInt16LE(18) * 16);
    assert.equal(start + count * 16, tile.readUInt16LE(14), "line table end");
  }
  let previousEnd = 0;
  for (let i = 0; i < count; i++) {
    const row = start + i * 16;
    const shape = row + tile.readUInt16LE(row);
    const points = tile.readUInt16LE(row + 2);
    const end = shape + 2 + points * 2;
    assert.ok(points > 0 && shape >= start + count * 16 && end <= tile.length, "line fits");
    if (i) assert.equal(shape, previousEnd, "line shapes contiguous");
    previousEnd = end;
    const label = tile.readUInt32LE(row + 4);
    if (label) checkLabel(label);
    if (label) counts.named++;
    counts.lines++;
    counts.vertices += points;
    // The independent control covers level zero (detailed geometry).
    if (vertex && tile.readUInt16LE(6) === 0) {
      const name = label
        ? data.toString("latin1", label + 4, label + data.readUInt16LE(label) - 1)
        : "";
      let x = unwrap(tile.readUInt16LE(shape), tile.readInt32LE(26));
      let y = unwrap(tile.readUInt16LE(shape + 2), tile.readInt32LE(30));
      for (let j = 0; j < points; j++) {
        if (j) {
          x += tile.readInt8(shape + 2 + 2 * j);
          y += tile.readInt8(shape + 3 + 2 * j);
        }
        vertex(name, x * (360 / 2 ** 24), y * (360 / 2 ** 24), j);
      }
    }
  }
}

export function readMap(map: Buffer, ann: Buffer, vertex?: Vertex) {
  const { data, pages: annPages } = unpack(ann, 4096);
  const labels = new Set<number>();
  for (let pos = 0; pos < data.length; ) {
    const len = data.readUInt16LE(pos);
    if (!len) {
      pos += 2;
      continue;
    }
    assert.ok(len >= 5 && pos + len <= data.length, "annotation fits");
    assert.equal(data.readUInt16LE(pos + 2), 1, "annotation type");
    assert.equal(data[pos + len - 1], 0, "annotation terminator");
    labels.add(pos);
    pos += len;
  }

  assert.equal(map.toString("ascii", 61, 68), "ETAKATE", "map signature");
  let offset = (map.readUInt16LE(0) + 1) & ~1;
  assert.ok(offset >= 68 && offset <= map.length, "map header fits");
  const ids = new Set<number>();
  const counts = { lines: 0, vertices: 0, named: 0 };
  const checkLabel = (label: number) => {
    assert.ok(labels.has(label), "line references annotation record");
  };
  while (offset < map.length) {
    const len = map.readUInt16LE(offset);
    assert.ok(len >= 48 && offset + len <= map.length, "tile fits");
    const tile = map.subarray(offset, offset + len);
    assert.equal(tile.readUInt16LE(2), 48, "tile header size");
    const id = tile.readUInt16LE(4);
    assert.ok(!ids.has(id), "duplicate tile id");
    ids.add(id);
    readLines(tile, 48, data, checkLabel, counts, vertex);
    offset += (len + 1) & ~1;
  }
  assert.equal(offset, map.length, "tile stream reaches EOF");
  return { annPages, annotations: labels.size, tiles: ids.size, ...counts };
}

// Deluxe 2002 interleaves tiles and annotation groups. Its 14-byte directory
// entries contain absolute tile addresses and the lengths of their targets.
// Back-references are common. The root is a tile too.
export function readMnt(file: Buffer, vertex?: Vertex) {
  const { data, pages } = unpack(file, 4096);
  const directory = data.readUInt16LE(16);
  assert.ok(data.subarray(48, directory).includes(Buffer.from("ETAKATE")), "MNT root signature");
  const visited = new Set<number>();
  const ids = new Set<number>();
  const pending = [0];
  const counts = { lines: 0, vertices: 0, named: 0 };
  while (pending.length) {
    const offset = pending.pop();
    assert.ok(offset !== undefined);
    if (visited.has(offset)) continue;
    visited.add(offset);
    const len = data.readUInt16LE(offset);
    assert.ok(len >= 48 && len <= data.length - offset, "MNT tile fits");
    const tile = data.subarray(offset, offset + len);
    assert.equal(tile.readUInt16LE(2), 48, "MNT tile header size");
    const id = tile.readUInt16LE(4);
    assert.ok(id <= data.readUInt16LE(4) && !ids.has(id), "invalid or duplicate MNT tile id");
    ids.add(id);
    const start = tile.readUInt16LE(16);
    const count = tile.readUInt16LE(24);
    assert.ok(start >= 48 && start + 14 * count <= len, "MNT tile directory fits");
    for (let i = 0; i < count; i++) {
      const row = start + 14 * i;
      const target = tile.readUInt32LE(row);
      assert.equal(data.readUInt16LE(target), tile.readUInt16LE(row + 4), "MNT target length");
      pending.push(target);
    }
    const checkLabel = (label: number) => {
      const size = data.readUInt16LE(label);
      assert.ok(size >= 5 && label + size <= data.length, "MNT label fits");
      assert.equal(data.readUInt16LE(label + 2), 1, "MNT annotation type");
      assert.equal(data[label + size - 1], 0, "MNT annotation terminator");
    };
    readLines(tile, start, data, checkLabel, counts, vertex);
  }
  assert.equal(ids.size, data.readUInt16LE(4) + 1, "MNT tile id count");
  return { pages, tiles: ids.size, ...counts };
}
