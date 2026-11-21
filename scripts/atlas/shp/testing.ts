// Writers for the shapefile readers' tests and the fixture clipper: a minimal
// dBase III table and a PolyLine/Polygon .shp, byte-for-byte what the readers
// accept. Not used at run time.

import type { DbfEncoding, DbfField, DbfValue } from "./dbf.ts";
import type { ShapeType, ShpRecord } from "./shp.ts";

function encodeText(s: string, encoding: DbfEncoding): Uint8Array {
  if (encoding === "utf-8") return new TextEncoder().encode(s);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c > 255) throw new Error(`writeDbf: ${JSON.stringify(s)} is not ${encoding}`);
    out[i] = c;
  }
  return out;
}

export function writeDbf(
  fields: readonly DbfField[],
  rows: readonly (readonly DbfValue[])[],
  encoding: DbfEncoding,
): Uint8Array {
  const headerLength = 32 + fields.length * 32 + 1;
  const recordLength = 1 + fields.reduce((n, f) => n + f.length, 0);
  const out = new Uint8Array(headerLength + rows.length * recordLength + 1);
  const dv = new DataView(out.buffer);
  out[0] = 0x03;
  dv.setUint32(4, rows.length, true);
  dv.setUint16(8, headerLength, true);
  dv.setUint16(10, recordLength, true);
  fields.forEach((f, k) => {
    const at = 32 + k * 32;
    out.set(new TextEncoder().encode(f.name.slice(0, 10)), at);
    out[at + 11] = f.type.charCodeAt(0);
    out[at + 16] = f.length;
    out[at + 17] = f.decimals;
  });
  out[32 + fields.length * 32] = 0x0d;
  rows.forEach((row, i) => {
    let at = headerLength + i * recordLength;
    out[at++] = 0x20;
    fields.forEach((f, k) => {
      const v = row[k] ?? null;
      let bytes: Uint8Array;
      let right = false;
      if (f.type === "C") {
        bytes = encodeText(String(v ?? ""), encoding);
      } else if (v === null) {
        bytes = f.type === "L" ? encodeText("?", encoding) : new Uint8Array(0);
      } else if (f.type === "L") {
        bytes = encodeText(v ? "T" : "F", encoding);
      } else if (f.type === "D") {
        bytes = encodeText(String(v).padStart(8, "0"), encoding);
      } else {
        bytes = encodeText(typeof v === "number" ? v.toFixed(f.decimals) : String(v), encoding);
        right = true;
      }
      if (bytes.length > f.length) throw new Error(`writeDbf: ${f.name} value too long`);
      const cell = new Uint8Array(f.length).fill(0x20);
      cell.set(bytes, right ? f.length - bytes.length : 0);
      out.set(cell, at);
      at += f.length;
    });
  });
  out[out.length - 1] = 0x1a;
  return out;
}

export function writeShp(type: ShapeType, records: readonly ShpRecord[]): Uint8Array {
  const sizes = records.map((r) => {
    if (r.parts.length === 0) return 4;
    const pts = r.parts.reduce((n, p) => n + p.length / 2, 0);
    return 44 + r.parts.length * 4 + pts * 16;
  });
  const total = 100 + sizes.reduce((n, s) => n + s + 8, 0);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setInt32(0, 9994, false);
  dv.setInt32(24, total / 2, false);
  dv.setInt32(28, 1000, true);
  dv.setInt32(32, type, true);
  const box = (parts: readonly Float64Array[]): number[] => {
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const p of parts)
      for (let i = 0; i < p.length; i += 2) {
        x0 = Math.min(x0, p[i] ?? 0);
        x1 = Math.max(x1, p[i] ?? 0);
        y0 = Math.min(y0, p[i + 1] ?? 0);
        y1 = Math.max(y1, p[i + 1] ?? 0);
      }
    return [x0, y0, x1, y1];
  };
  const all = box(records.flatMap((r) => r.parts));
  (Number.isFinite(all[0]) ? all : [0, 0, 0, 0]).forEach((v, k) => {
    dv.setFloat64(36 + k * 8, v, true);
  });
  let at = 100;
  records.forEach((r, i) => {
    const size = sizes[i] ?? 0;
    dv.setInt32(at, i + 1, false);
    dv.setInt32(at + 4, size / 2, false);
    at += 8;
    if (r.parts.length === 0) {
      dv.setInt32(at, 0, true);
    } else {
      dv.setInt32(at, type, true);
      box(r.parts).forEach((v, k) => {
        dv.setFloat64(at + 4 + k * 8, v, true);
      });
      const pts = r.parts.reduce((n, p) => n + p.length / 2, 0);
      dv.setInt32(at + 36, r.parts.length, true);
      dv.setInt32(at + 40, pts, true);
      let idx = 0;
      let p0 = at + 44 + r.parts.length * 4;
      r.parts.forEach((p, k) => {
        dv.setInt32(at + 44 + k * 4, idx, true);
        for (let j = 0; j < p.length; j++) dv.setFloat64(p0 + j * 8, p[j] ?? 0, true);
        p0 += p.length * 8;
        idx += p.length / 2;
      });
    }
    at += size;
  });
  return out;
}

/**
 * A dBase table holding only the given rows (0-based, in the order given),
 * each record copied byte for byte with the source's header. The fixture
 * clipper uses this rather than writeDbf, which would re-render N/F cells
 * with toFixed (Atack's Miles carries 12 decimals in an F19.11 field) and
 * cannot write every windows-1252 character.
 */
export function clipDbf(bytes: Uint8Array, rows: readonly number[]): Uint8Array {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = dv.getUint32(4, true);
  const headerLength = dv.getUint16(8, true);
  const recordLength = dv.getUint16(10, true);
  const out = new Uint8Array(headerLength + rows.length * recordLength + 1);
  out.set(bytes.subarray(0, headerLength));
  new DataView(out.buffer).setUint32(4, rows.length, true);
  rows.forEach((r, i) => {
    if (r < 0 || r >= count) throw new Error(`clipDbf: row ${String(r)} of ${String(count)}`);
    const from = headerLength + r * recordLength;
    out.set(bytes.subarray(from, from + recordLength), headerLength + i * recordLength);
  });
  out[out.length - 1] = 0x1a;
  return out;
}

/**
 * A PolyLine/Polygon .shp holding only the given records (0-based, in the order
 * given), renumbered from 1, with the header's bbox recomputed from the kept
 * records and each record's content bytes copied unchanged (so its own bbox
 * and doubles are exact). The fixture clipper uses it.
 */
export function clipShp(bytes: Uint8Array, rows: readonly number[]): Uint8Array {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = dv.getInt32(24, false) * 2;
  const spans: [number, number][] = [];
  for (let at = 100; at < end; ) {
    const length = dv.getInt32(at + 4, false) * 2;
    spans.push([at + 8, length]);
    at += 8 + length;
  }
  let total = 100;
  for (const r of rows) {
    const span = spans[r];
    if (span === undefined) throw new Error(`clipShp: row ${String(r)} of ${String(spans.length)}`);
    total += 8 + span[1];
  }
  const out = new Uint8Array(total);
  out.set(bytes.subarray(0, 100));
  const ov = new DataView(out.buffer);
  ov.setInt32(24, total / 2, false);
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  let at = 100;
  rows.forEach((r, i) => {
    const [start, length] = spans[r] as [number, number];
    ov.setInt32(at, i + 1, false);
    ov.setInt32(at + 4, length / 2, false);
    out.set(bytes.subarray(start, start + length), at + 8);
    // A non-null record carries its own bbox at content offset 4.
    if (dv.getInt32(start, true) !== 0) {
      x0 = Math.min(x0, dv.getFloat64(start + 4, true));
      y0 = Math.min(y0, dv.getFloat64(start + 12, true));
      x1 = Math.max(x1, dv.getFloat64(start + 20, true));
      y1 = Math.max(y1, dv.getFloat64(start + 28, true));
    }
    at += 8 + length;
  });
  (Number.isFinite(x0) ? [x0, y0, x1, y1] : [0, 0, 0, 0]).forEach((v, k) => {
    ov.setFloat64(36 + k * 8, v, true);
  });
  return out;
}
