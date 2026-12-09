// apps/atlas/topo/format.ts
// USGS Historical Topographic Map Collection (HTMC) tile archive (`ATT1`).
// Stores pre-tiled PNG/JPEG/WebP USGS topo quads/overviews in `topo/tiles.bin`
// with a deflated spatial/temporal directory so the topo worker slices only the
// viewport's tiles without decoding images on the main thread. Pure and DOM-free.

import { atIndex } from "../must.ts";
import { ByteReader, ByteWriter, type Deflate } from "../tiger/codec.ts";
import { readU64, writeU64 } from "../tiger/streets.ts";

export const TOPO_MAGIC = "ATT1";
export const TOPO_FILE = "topo/tiles.bin";
export const TOPO_HEADER_BYTES = 24;
export const TOPO_MIMES = ["image/png", "image/jpeg", "image/webp"] as const;

const TOPO_VERSION = 1;
const E5 = 1e5;

export type TopoMime = 0 | 1 | 2;

export interface TopoTileInput {
  readonly z: number;
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
  readonly year: number;
  readonly scale: number;
  readonly sheet: string;
  readonly mime: TopoMime;
  readonly bytes: Uint8Array;
}

export interface TopoTileEntry {
  readonly id: number;
  readonly z: number;
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
  readonly year: number;
  readonly scale: number;
  readonly sheet: string;
  readonly mime: TopoMime;
  readonly offset: number;
  readonly length: number;
}

export interface TopoIndex {
  readonly count: number;
  readonly entries: readonly TopoTileEntry[];
  readonly levels: readonly number[];
}

export interface TopoHeader {
  readonly count: number;
  readonly dirOffset: number;
  readonly dirLen: number;
}

const utf8 = new TextEncoder();
const utf8Dec = new TextDecoder("utf-8", { fatal: true });

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const toE5 = (deg: number): number => Math.round(deg * E5);

/** Encodes raster tiles into an `ATT1` binary archive. */
export function encodeTopoTiles(tiles: readonly TopoTileInput[], deflate: Deflate): Uint8Array {
  const ordered = [...tiles].sort(
    (a, b) =>
      a.z - b.z ||
      toE5(a.west) - toE5(b.west) ||
      toE5(a.south) - toE5(b.south) ||
      toE5(a.east) - toE5(b.east) ||
      toE5(a.north) - toE5(b.north) ||
      a.year - b.year ||
      a.scale - b.scale ||
      byText(a.sheet, b.sheet),
  );

  const sheets: string[] = [];
  const sheetIds = new Map<string, number>();
  for (const t of ordered) {
    if (!sheetIds.has(t.sheet)) {
      sheetIds.set(t.sheet, sheets.length);
      sheets.push(t.sheet);
    }
  }

  const w = new ByteWriter().uvarint(sheets.length);
  for (const s of sheets) {
    const b = utf8.encode(s);
    w.uvarint(b.length).bytes(b);
  }
  w.uvarint(ordered.length);

  let payloadLen = 0;
  for (const t of ordered) {
    if (!Number.isInteger(t.z) || t.z < 0 || t.z > 255) {
      throw new RangeError(`topo: zoom level ${String(t.z)} out of 0..255`);
    }
    const sid = sheetIds.get(t.sheet) ?? 0;
    w.u8(t.z)
      .u8(t.mime)
      .uvarint(t.year)
      .uvarint(t.scale)
      .svarint(toE5(t.west))
      .svarint(toE5(t.south))
      .svarint(toE5(t.east))
      .svarint(toE5(t.north))
      .uvarint(sid)
      .uvarint(t.bytes.length);
    payloadLen += t.bytes.length;
  }

  const dir = deflate(w.finish());
  const dirOffset = TOPO_HEADER_BYTES + payloadLen;
  const out = new Uint8Array(dirOffset + dir.length);
  for (let i = 0; i < 4; i++) out[i] = TOPO_MAGIC.charCodeAt(i);
  const dv = new DataView(out.buffer);
  dv.setUint32(4, TOPO_VERSION, true);
  dv.setUint32(8, ordered.length, true);
  writeU64(dv, 12, dirOffset);
  dv.setUint32(20, dir.length, true);

  let pos = TOPO_HEADER_BYTES;
  for (const t of ordered) {
    out.set(t.bytes, pos);
    pos += t.bytes.length;
  }
  out.set(dir, dirOffset);
  return out;
}

/** Reads and validates the 24-byte `ATT1` header. */
export function readTopoHeader(bytes: Uint8Array): TopoHeader {
  if (bytes.length < TOPO_HEADER_BYTES) {
    throw new TypeError(`topo: truncated header (${String(bytes.length)} bytes)`);
  }
  const magic = String.fromCharCode(
    atIndex(bytes, 0),
    atIndex(bytes, 1),
    atIndex(bytes, 2),
    atIndex(bytes, 3),
  );
  if (magic !== TOPO_MAGIC) throw new TypeError(`topo: magic ${JSON.stringify(magic)}`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = dv.getUint32(4, true);
  if (version !== TOPO_VERSION) throw new TypeError(`topo: version ${String(version)}`);
  const count = dv.getUint32(8, true);
  const dirOffset = readU64(dv, 12);
  const dirLen = dv.getUint32(20, true);
  if (dirOffset < TOPO_HEADER_BYTES) {
    throw new TypeError(`topo: dirOffset ${String(dirOffset)} before header`);
  }
  return { count, dirOffset, dirLen };
}

/** Decodes an inflated `ATT1` directory payload into a spatial/temporal tile index. */
export function decodeTopoDirectory(raw: Uint8Array, dirOffset: number): TopoIndex {
  const r = new ByteReader(raw, TOPO_FILE);
  const sheetCount = r.uvarint();
  const sheets: string[] = [];
  for (let i = 0; i < sheetCount; i++) {
    sheets.push(utf8Dec.decode(r.bytes(r.uvarint())));
  }
  const count = r.uvarint();
  const entries: TopoTileEntry[] = [];
  const levelSet = new Set<number>();
  let offset = TOPO_HEADER_BYTES;

  for (let i = 0; i < count; i++) {
    const z = r.u8();
    const mimeRaw = r.u8();
    if (mimeRaw > 2) throw new TypeError(`topo: invalid mime index ${String(mimeRaw)}`);
    const mime = mimeRaw as TopoMime;
    const year = r.uvarint();
    const scale = r.uvarint();
    const west = r.svarint() / E5;
    const south = r.svarint() / E5;
    const east = r.svarint() / E5;
    const north = r.svarint() / E5;
    const sheetIdx = r.uvarint();
    const sheet = sheets[sheetIdx];
    if (sheet === undefined) {
      throw new TypeError(`topo: sheet index ${String(sheetIdx)} out of range`);
    }
    const length = r.uvarint();
    if (offset + length > dirOffset) {
      throw new TypeError(`topo: tile ${String(i)} extends past dirOffset`);
    }
    entries.push({ id: i, z, west, south, east, north, year, scale, sheet, mime, offset, length });
    levelSet.add(z);
    offset += length;
  }
  if (!r.done) throw new TypeError(`topo: trailing bytes after ${String(count)} entries`);
  if (offset !== dirOffset) {
    throw new TypeError(
      `topo: tile bytes end at ${String(offset)}, expected dirOffset ${String(dirOffset)}`,
    );
  }
  const levels = [...levelSet].sort((a, b) => a - b);
  return { count, entries, levels };
}

function chooseLevel(index: TopoIndex, spanDeg: number): number | null {
  if (index.levels.length === 0) return null;
  const widthsByZ = new Map<number, number[]>();
  for (const e of index.entries) {
    const arr = widthsByZ.get(e.z);
    const w = e.east - e.west;
    if (arr) arr.push(w);
    else widthsByZ.set(e.z, [w]);
  }
  const threshold = spanDeg * 1.5;
  let bestFitZ: number | null = null;
  let bestFitWidth = -1;
  let finestZ = atIndex(index.levels, 0);
  let finestWidth = Infinity;
  for (const z of index.levels) {
    const ws = widthsByZ.get(z);
    if (!ws || ws.length === 0) continue;
    ws.sort((a, b) => a - b);
    const median = atIndex(ws, Math.floor(ws.length / 2));
    if (median < finestWidth) {
      finestWidth = median;
      finestZ = z;
    }
    if (median <= threshold && median > bestFitWidth) {
      bestFitWidth = median;
      bestFitZ = z;
    }
  }
  return bestFitZ ?? finestZ;
}

/**
 * Selects visible topo tiles for `box`, choosing the appropriate zoom level for
 * `spanDeg` and deduplicating quad footprints according to `year`.
 */
export function selectTopoTiles(
  index: TopoIndex,
  box: readonly [number, number, number, number],
  spanDeg: number,
  year: number | null,
  maxTiles = 64,
): TopoTileEntry[] {
  const z = chooseLevel(index, spanDeg);
  if (z === null) return [];

  const [west, south, east, north] = box;
  const byQuad = new Map<string, TopoTileEntry>();

  for (const e of index.entries) {
    if (e.z !== z) continue;
    if (e.east <= west || e.west >= east || e.north <= south || e.south >= north) continue;
    if (year !== null && (e.year === 0 || e.year > year)) continue;

    const quadKey = `${String(toE5(e.west))},${String(toE5(e.south))},${String(toE5(e.east))},${String(toE5(e.north))}`;
    const prev = byQuad.get(quadKey);
    if (
      !prev ||
      e.year > prev.year ||
      (e.year === prev.year && (e.scale < prev.scale || (e.scale === prev.scale && e.id > prev.id)))
    ) {
      byQuad.set(quadKey, e);
    }
  }

  const cx = (west + east) / 2;
  const cy = (south + north) / 2;
  const dist2 = (t: TopoTileEntry): number => {
    const dx = (t.west + t.east) / 2 - cx;
    const dy = (t.south + t.north) / 2 - cy;
    return dx * dx + dy * dy;
  };
  return [...byQuad.values()]
    .sort((a, b) => dist2(a) - dist2(b) || a.west - b.west || a.south - b.south)
    .slice(0, maxTiles);
}

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_LOOKUP = (() => {
  const table = new Int16Array(256).fill(-1);
  for (let i = 0; i < B64_ALPHABET.length; i++) table[B64_ALPHABET.charCodeAt(i)] = i;
  return table;
})();

/** Pure RFC 4648 base64 encoder (DOM-free for headless workers). */
export function encodeBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 3) {
    const a = atIndex(bytes, i);
    const hasB = i + 1 < bytes.length;
    const hasC = i + 2 < bytes.length;
    const b = hasB ? atIndex(bytes, i + 1) : 0;
    const c = hasC ? atIndex(bytes, i + 2) : 0;
    const triple = (a << 16) | (b << 8) | c;
    parts.push(
      B64_ALPHABET.charAt((triple >>> 18) & 63),
      B64_ALPHABET.charAt((triple >>> 12) & 63),
      hasB ? B64_ALPHABET.charAt((triple >>> 6) & 63) : "=",
      hasC ? B64_ALPHABET.charAt(triple & 63) : "=",
    );
  }
  return parts.join("");
}

/** Pure RFC 4648 base64 decoder (DOM-free for painter workers). */
export function decodeBase64(text: string): Uint8Array {
  if (text.length === 0) return new Uint8Array(0);
  if (text.length % 4 !== 0) throw new TypeError("base64: invalid length");
  let pad = 0;
  if (text.endsWith("==")) pad = 2;
  else if (text.endsWith("=")) pad = 1;
  const out = new Uint8Array((text.length / 4) * 3 - pad);
  let p = 0;
  for (let i = 0; i < text.length; i += 4) {
    const c0 = B64_LOOKUP[text.charCodeAt(i)] ?? -1;
    const c1 = B64_LOOKUP[text.charCodeAt(i + 1)] ?? -1;
    const isPad2 = i + 2 >= text.length - pad && pad === 2;
    const isPad3 = i + 3 >= text.length - pad && pad >= 1;
    const c2 = isPad2 ? 0 : (B64_LOOKUP[text.charCodeAt(i + 2)] ?? -1);
    const c3 = isPad3 ? 0 : (B64_LOOKUP[text.charCodeAt(i + 3)] ?? -1);
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) throw new TypeError("base64: invalid character");
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    out[p++] = (triple >>> 16) & 0xff;
    if (!isPad2) out[p++] = (triple >>> 8) & 0xff;
    if (!isPad3) out[p++] = triple & 0xff;
  }
  return out;
}
