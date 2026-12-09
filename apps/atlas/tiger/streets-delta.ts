// streets-delta.ts — `streets-delta.bin` ("ATD1"): a tile-level delta over a
// base `streets.bin` ("ATS1"). Unchanged tiles and unchanged 0.5° name
// buckets stay on the base disc and are sliced directly from `baseBlob`;
// changed and added tiles/buckets sit inline in target Hilbert / bucket order.
//
// File layout (little-endian):
//   - 60-byte header: 12-byte v3 header (magic "ATD1"), u32 tileMicro,
//     u32 bucketTiles, u32 q, u64 dirOffset, u32 dirLen, u64 bucketsOffset,
//     u32 bucketsLen, u32 visitorsLen, u64 baseSize;
//   - changed/added tile geometry blocks, in target Hilbert order;
//   - changed/added bucket names blocks, in target bucket-table order;
//   - deflated delta directory, delta bucket table, and target visitors.
//
// `openDeltaStreetStore` satisfies the exact `StreetStore` contract of
// `streets.ts` by reading unchanged blocks from `baseBlob` and changed/added
// blocks from `deltaBlob`, while `applyStreetsDelta` reconstructs target
// `streets.bin` bytes identically via `encodeStreetsFile`. Pure and headless.

import { atIndex, must } from "../must.ts";
import {
  ByteReader,
  ByteWriter,
  type Deflate,
  hilbertIndex,
  inflateNamed,
  onHilbertGrid,
  readRange,
  readStreetHeader,
  splitChainId,
  writeStreetHeader,
} from "./codec.ts";
import { STREET_Q } from "./street-length.ts";
import {
  BUCKET_TILES,
  MAX_TILE_CHAINS,
  NAMES_CACHE_BYTES,
  NAMES_CACHE_BUCKETS,
  STREET_TILE_MICRO,
  STREETS_FILE,
  STREETS_HEADER_BYTES,
  STREETS_MAGIC,
  bucketOf,
  coalesceRuns,
  decodeBucketNames,
  decodeBucketTable,
  decodeStreetDirectory,
  decodeTileGeometry,
  decodeVisitors,
  encodeStreetsFile,
  encodeVisitors,
  readU64,
  writeU64,
  type StreetClass,
  type StreetDirEntry,
  type StreetStore,
  type TileGeometry,
  type TileNames,
} from "./streets.ts";
import { promiseLru } from "./promise-lru.ts";

export const STREETS_DELTA_MAGIC = "ATD1";
export const STREETS_DELTA_FILE = "streets-delta.bin";
export const STREETS_DELTA_HEADER_BYTES = 60;

const RUN_GAP_TILES = 8;

export interface StreetsDeltaStats {
  readonly baseTiles: number;
  readonly targetTiles: number;
  readonly unchangedTiles: number;
  readonly changedTiles: number;
  readonly addedTiles: number;
  readonly removedTiles: number;
  readonly unchangedBuckets: number;
  readonly changedBuckets: number;
  readonly baseBytes: number;
  readonly targetBytes: number;
  readonly deltaBytes: number;
}

interface ParsedStreetsHeader {
  readonly dirOffset: number;
  readonly dirLen: number;
  readonly bucketsOffset: number;
  readonly bucketsLen: number;
  readonly visitorsLen: number;
}

interface ParsedDeltaHeader extends ParsedStreetsHeader {
  readonly baseSize: number;
}

interface DeltaDirEntry {
  readonly entry: StreetDirEntry;
  readonly fromBase: boolean;
  readonly baseIndex: number;
  readonly srcOffset: number;
  readonly srcLength: number;
}

interface DeltaBucketEntry {
  readonly bx: number;
  readonly by: number;
  readonly fromBase: boolean;
  readonly srcOffset: number;
  readonly length: number;
}

function tileKey(tx: number, ty: number): string {
  return `${String(tx)},${String(ty)}`;
}

function tileName(tx: number, ty: number): string {
  return `tile ${tileKey(tx, ty)}`;
}

function cmpNum(a: number, b: number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (atIndex(a, i) !== atIndex(b, i)) return false;
  return true;
}

function readReach(v: number, what: string): 0 | 1 | 2 | 3 {
  if (v !== 0 && v !== 1 && v !== 2 && v !== 3)
    throw new RangeError(`${what}: reach ${String(v)} is not 0..3`);
  return v;
}

function checkFixedGrid(v: DataView, what: string): void {
  const fixed: [string, number, number][] = [
    ["tileMicro", v.getUint32(12, true), STREET_TILE_MICRO],
    ["bucketTiles", v.getUint32(16, true), BUCKET_TILES],
    ["q", v.getUint32(20, true), STREET_Q],
  ];
  for (const [name, got, want] of fixed)
    if (got !== want) throw new Error(`${what}: ${name} ${String(got)} is not ${String(want)}`);
}

function readStreetsMeta(head: Uint8Array, fileSize: number, what: string): ParsedStreetsHeader {
  if (head.length < STREETS_HEADER_BYTES) throw new Error(`${what}: truncated header`);
  readStreetHeader(head, STREETS_MAGIC, what);
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
  checkFixedGrid(v, what);
  const dirOffset = readU64(v, 24);
  const dirLen = v.getUint32(32, true);
  const bucketsOffset = readU64(v, 36);
  const bucketsLen = v.getUint32(44, true);
  const visitorsLen = v.getUint32(48, true);
  if (
    dirOffset < STREETS_HEADER_BYTES ||
    dirOffset + dirLen !== bucketsOffset ||
    bucketsOffset + bucketsLen + visitorsLen > fileSize
  ) {
    throw new Error(`${what}: header section bounds out of range`);
  }
  return { dirOffset, dirLen, bucketsOffset, bucketsLen, visitorsLen };
}

function readDeltaMeta(head: Uint8Array, deltaSize: number, baseSize: number): ParsedDeltaHeader {
  const what = STREETS_DELTA_FILE;
  if (head.length < STREETS_DELTA_HEADER_BYTES) throw new Error(`${what}: truncated header`);
  readStreetHeader(head, STREETS_DELTA_MAGIC, what);
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
  checkFixedGrid(v, what);
  const dirOffset = readU64(v, 24);
  const dirLen = v.getUint32(32, true);
  const bucketsOffset = readU64(v, 36);
  const bucketsLen = v.getUint32(44, true);
  const visitorsLen = v.getUint32(48, true);
  const wantBaseSize = readU64(v, 52);
  if (wantBaseSize !== baseSize) {
    throw new Error(
      `${what}: base ${STREETS_FILE} size ${String(baseSize)}, expected ${String(wantBaseSize)}`,
    );
  }
  if (
    dirOffset < STREETS_DELTA_HEADER_BYTES ||
    dirOffset + dirLen !== bucketsOffset ||
    bucketsOffset + bucketsLen + visitorsLen > deltaSize
  ) {
    throw new Error(`${what}: header section bounds out of range`);
  }
  return { dirOffset, dirLen, bucketsOffset, bucketsLen, visitorsLen, baseSize: wantBaseSize };
}

function validateBaseLayout(
  entries: readonly StreetDirEntry[],
  buckets: readonly { bx: number; by: number; length: number }[],
  dirOffset: number,
  fileSize: number,
  what: string,
): {
  tileMap: Map<string, { index: number; entry: StreetDirEntry }>;
  bucketMap: Map<string, { offset: number; length: number; tiles: StreetDirEntry[] }>;
} {
  const tileMap = new Map<string, { index: number; entry: StreetDirEntry }>();
  const hilbert = new Float64Array(entries.length);
  let geomEnd = STREETS_HEADER_BYTES;
  entries.forEach((e, i) => {
    const label = `${what} ${tileName(e.tx, e.ty)}`;
    const h = hilbertIndex(e.tx, e.ty);
    if (i > 0 && h <= atIndex(hilbert, i - 1))
      throw new Error(`${label}: directory is not in Hilbert order`);
    hilbert[i] = h;
    if (e.offset < geomEnd) throw new Error(`${label}: block overlaps the one before`);
    if (e.offset + e.length > dirOffset || e.offset + e.length > fileSize)
      throw new Error(`${label}: block extends past directory`);
    geomEnd = e.offset + e.length;
    tileMap.set(tileKey(e.tx, e.ty), { index: i, entry: e });
  });

  const bucketMap = new Map<string, { offset: number; length: number; tiles: StreetDirEntry[] }>();
  let at = geomEnd;
  for (const b of buckets) {
    const key = tileKey(b.bx, b.by);
    if (bucketMap.has(key)) throw new Error(`${what}: duplicate bucket ${key}`);
    bucketMap.set(key, { offset: at, length: b.length, tiles: [] });
    at += b.length;
  }
  if (at !== dirOffset) {
    throw new Error(
      `${what}: names blocks end at ${String(at)}, not directory offset ${String(dirOffset)}`,
    );
  }
  for (const e of entries) {
    const [bx, by] = bucketOf(e.tx, e.ty);
    const b = bucketMap.get(tileKey(bx, by));
    if (b) b.tiles.push(e);
  }
  return { tileMap, bucketMap };
}

function encodeDeltaHeader(
  dirOffset: number,
  dirLen: number,
  bucketsLen: number,
  visitorsLen: number,
  baseSize: number,
): Uint8Array {
  const head = new Uint8Array(STREETS_DELTA_HEADER_BYTES);
  head.set(writeStreetHeader(STREETS_DELTA_MAGIC));
  const v = new DataView(head.buffer);
  v.setUint32(12, STREET_TILE_MICRO, true);
  v.setUint32(16, BUCKET_TILES, true);
  v.setUint32(20, STREET_Q, true);
  writeU64(v, 24, dirOffset);
  v.setUint32(32, dirLen, true);
  writeU64(v, 36, dirOffset + dirLen);
  v.setUint32(44, bucketsLen, true);
  v.setUint32(48, visitorsLen, true);
  writeU64(v, 52, baseSize);
  return head;
}

function decodeDeltaDirectory(
  raw: Uint8Array,
  baseTileMap: ReadonlyMap<string, { index: number; entry: StreetDirEntry }>,
  deltaDirOffset: number,
): { rows: DeltaDirEntry[]; geomEnd: number } {
  const r = new ByteReader(raw, `${STREETS_DELTA_FILE} directory`);
  const n = r.uvarint();
  const rows: DeltaDirEntry[] = [];
  let tx = 0;
  let ty = 0;
  let deltaAt = STREETS_DELTA_HEADER_BYTES;
  let targetAt = STREETS_HEADER_BYTES;

  for (let i = 0; i < n; i++) {
    tx += r.svarint();
    ty += r.svarint();
    const flags = r.uvarint();
    if (flags > 31) throw new Error(`${STREETS_DELTA_FILE} ${tileName(tx, ty)}: invalid flags`);
    const fromBase = (flags & 1) !== 0;
    const reachE = readReach((flags >> 1) & 3, `${STREETS_DELTA_FILE} ${tileName(tx, ty)}`);
    const reachN = readReach((flags >> 3) & 3, `${STREETS_DELTA_FILE} ${tileName(tx, ty)}`);
    const chains = r.uvarint();
    if (chains >= MAX_TILE_CHAINS) {
      throw new RangeError(
        `${STREETS_DELTA_FILE} ${tileName(tx, ty)}: ${String(chains)} chains is over the limit`,
      );
    }

    if (fromBase) {
      const base = baseTileMap.get(tileKey(tx, ty));
      if (!base) {
        throw new Error(
          `${STREETS_DELTA_FILE} ${tileName(tx, ty)}: marked unchanged, but missing in base ${STREETS_FILE}`,
        );
      }
      if (base.entry.chains !== chains) {
        throw new Error(
          `${STREETS_DELTA_FILE} ${tileName(tx, ty)}: chain count ${String(chains)} differs from base ${String(base.entry.chains)}`,
        );
      }
      const length = base.entry.length;
      rows.push({
        entry: { tx, ty, offset: targetAt, length, chains, reachE, reachN },
        fromBase: true,
        baseIndex: base.index,
        srcOffset: base.entry.offset,
        srcLength: length,
      });
      targetAt += length;
    } else {
      const length = r.uvarint();
      if (deltaAt + length > deltaDirOffset) {
        throw new Error(
          `${STREETS_DELTA_FILE} ${tileName(tx, ty)}: inline block extends past directory`,
        );
      }
      rows.push({
        entry: { tx, ty, offset: targetAt, length, chains, reachE, reachN },
        fromBase: false,
        baseIndex: -1,
        srcOffset: deltaAt,
        srcLength: length,
      });
      deltaAt += length;
      targetAt += length;
    }
  }
  if (!r.done) {
    throw new Error(`${STREETS_DELTA_FILE} directory: bytes after ${String(n)} entries`);
  }
  return { rows, geomEnd: deltaAt };
}

function decodeDeltaBuckets(
  raw: Uint8Array,
  baseBucketMap: ReadonlyMap<string, { offset: number; length: number; tiles: StreetDirEntry[] }>,
  geomEnd: number,
  deltaDirOffset: number,
): DeltaBucketEntry[] {
  const r = new ByteReader(raw, `${STREETS_DELTA_FILE} bucket table`);
  const n = r.uvarint();
  const out: DeltaBucketEntry[] = [];
  const seen = new Set<string>();
  let bx = 0;
  let by = 0;
  let deltaAt = geomEnd;

  for (let i = 0; i < n; i++) {
    bx += r.svarint();
    by += r.svarint();
    const key = tileKey(bx, by);
    if (seen.has(key)) throw new Error(`${STREETS_DELTA_FILE} bucket table: duplicate ${key}`);
    seen.add(key);
    const flag = r.u8();
    if (flag !== 0 && flag !== 1) {
      throw new Error(`${STREETS_DELTA_FILE} bucket table: invalid flag ${String(flag)}`);
    }
    const fromBase = flag === 1;
    if (fromBase) {
      const base = baseBucketMap.get(key);
      if (!base) {
        throw new Error(
          `${STREETS_DELTA_FILE} bucket ${key}: marked unchanged, but missing in base ${STREETS_FILE}`,
        );
      }
      out.push({ bx, by, fromBase: true, srcOffset: base.offset, length: base.length });
    } else {
      const length = r.uvarint();
      if (deltaAt + length > deltaDirOffset) {
        throw new Error(`${STREETS_DELTA_FILE} bucket ${key}: inline block extends past directory`);
      }
      out.push({ bx, by, fromBase: false, srcOffset: deltaAt, length });
      deltaAt += length;
    }
  }
  if (!r.done) {
    throw new Error(`${STREETS_DELTA_FILE} bucket table: bytes after ${String(n)} rows`);
  }
  if (deltaAt !== deltaDirOffset) {
    throw new Error(
      `${STREETS_DELTA_FILE}: names blocks end at ${String(deltaAt)}, not directory offset ${String(deltaDirOffset)}`,
    );
  }
  return out;
}

function sameBucketTileSequence(
  baseTiles: readonly StreetDirEntry[],
  targetTiles: readonly StreetDirEntry[],
): boolean {
  if (baseTiles.length !== targetTiles.length) return false;
  for (let i = 0; i < baseTiles.length; i++) {
    const a = atIndex(baseTiles, i);
    const b = atIndex(targetTiles, i);
    if (a.tx !== b.tx || a.ty !== b.ty || a.chains !== b.chains) return false;
  }
  return true;
}

/**
 * Builds an `ATD1` delta between `baseBytes` and `targetBytes` (`streets.bin`).
 */
export async function buildStreetsDelta(
  baseBytes: Uint8Array,
  targetBytes: Uint8Array,
  deflate: Deflate,
): Promise<{ delta: Uint8Array; stats: StreetsDeltaStats }> {
  const baseHead = readStreetsMeta(baseBytes, baseBytes.length, `base ${STREETS_FILE}`);
  const targetHead = readStreetsMeta(targetBytes, targetBytes.length, `target ${STREETS_FILE}`);

  const [baseDirRaw, baseBucketsRaw, targetDirRaw, targetBucketsRaw, targetVisitorsRaw] =
    await Promise.all([
      inflateNamed(
        baseBytes.subarray(baseHead.dirOffset, baseHead.dirOffset + baseHead.dirLen),
        `base ${STREETS_FILE} directory`,
      ),
      inflateNamed(
        baseBytes.subarray(baseHead.bucketsOffset, baseHead.bucketsOffset + baseHead.bucketsLen),
        `base ${STREETS_FILE} bucket table`,
      ),
      inflateNamed(
        targetBytes.subarray(targetHead.dirOffset, targetHead.dirOffset + targetHead.dirLen),
        `target ${STREETS_FILE} directory`,
      ),
      inflateNamed(
        targetBytes.subarray(
          targetHead.bucketsOffset,
          targetHead.bucketsOffset + targetHead.bucketsLen,
        ),
        `target ${STREETS_FILE} bucket table`,
      ),
      inflateNamed(
        targetBytes.subarray(
          targetHead.bucketsOffset + targetHead.bucketsLen,
          targetHead.bucketsOffset + targetHead.bucketsLen + targetHead.visitorsLen,
        ),
        `target ${STREETS_FILE} visitors`,
      ),
    ]);

  const baseEntries = decodeStreetDirectory(baseDirRaw);
  const baseBuckets = decodeBucketTable(baseBucketsRaw);
  const base = validateBaseLayout(
    baseEntries,
    baseBuckets,
    baseHead.dirOffset,
    baseBytes.length,
    `base ${STREETS_FILE}`,
  );

  const targetEntries = decodeStreetDirectory(targetDirRaw);
  const targetBuckets = decodeBucketTable(targetBucketsRaw);
  const target = validateBaseLayout(
    targetEntries,
    targetBuckets,
    targetHead.dirOffset,
    targetBytes.length,
    `target ${STREETS_FILE}`,
  );
  const visitors = decodeVisitors(targetVisitorsRaw);

  const dirW = new ByteWriter().uvarint(targetEntries.length);
  const inlineGeom: Uint8Array[] = [];
  let ptx = 0;
  let pty = 0;
  let ph = -1;
  let unchangedTiles = 0;
  let changedTiles = 0;
  let addedTiles = 0;
  const targetKeys = new Set<string>();

  for (const t of targetEntries) {
    const key = tileKey(t.tx, t.ty);
    targetKeys.add(key);
    const h = hilbertIndex(t.tx, t.ty);
    if (h <= ph) throw new Error(`target ${STREETS_FILE} ${tileName(t.tx, t.ty)}: Hilbert order`);
    ph = h;

    const tBlock = targetBytes.subarray(t.offset, t.offset + t.length);
    const b = base.tileMap.get(key);
    const unchanged =
      b !== undefined &&
      b.entry.chains === t.chains &&
      bytesEqual(tBlock, baseBytes.subarray(b.entry.offset, b.entry.offset + b.entry.length));

    if (unchanged) unchangedTiles++;
    else if (b !== undefined) changedTiles++;
    else addedTiles++;

    const flags = (unchanged ? 1 : 0) | ((t.reachE & 3) << 1) | ((t.reachN & 3) << 3);
    dirW
      .svarint(t.tx - ptx)
      .svarint(t.ty - pty)
      .uvarint(flags)
      .uvarint(t.chains);
    if (!unchanged) {
      dirW.uvarint(tBlock.length);
      inlineGeom.push(tBlock);
    }
    ptx = t.tx;
    pty = t.ty;
  }

  let removedTiles = 0;
  for (const e of baseEntries) {
    if (!targetKeys.has(tileKey(e.tx, e.ty))) removedTiles++;
  }

  const bucketW = new ByteWriter().uvarint(targetBuckets.length);
  const inlineBuckets: Uint8Array[] = [];
  let pbx = 0;
  let pby = 0;
  let unchangedBuckets = 0;
  let changedBuckets = 0;

  for (const tb of targetBuckets) {
    const key = tileKey(tb.bx, tb.by);
    const tInfo = must(target.bucketMap.get(key), `target bucket ${key}`);
    const tBlock = targetBytes.subarray(tInfo.offset, tInfo.offset + tInfo.length);
    const bInfo = base.bucketMap.get(key);
    const unchanged =
      bInfo !== undefined &&
      sameBucketTileSequence(bInfo.tiles, tInfo.tiles) &&
      bytesEqual(tBlock, baseBytes.subarray(bInfo.offset, bInfo.offset + bInfo.length));

    if (unchanged) unchangedBuckets++;
    else changedBuckets++;

    bucketW
      .svarint(tb.bx - pbx)
      .svarint(tb.by - pby)
      .u8(unchanged ? 1 : 0);
    if (!unchanged) {
      bucketW.uvarint(tBlock.length);
      inlineBuckets.push(tBlock);
    }
    pbx = tb.bx;
    pby = tb.by;
  }

  const dirSection = deflate(dirW.finish());
  const bucketSection = deflate(bucketW.finish());
  const visitorsSection = encodeVisitors(visitors, deflate);

  let dirOffset = STREETS_DELTA_HEADER_BYTES;
  for (const b of inlineGeom) dirOffset += b.length;
  for (const b of inlineBuckets) dirOffset += b.length;

  const head = encodeDeltaHeader(
    dirOffset,
    dirSection.length,
    bucketSection.length,
    visitorsSection.length,
    baseBytes.length,
  );

  const out = new ByteWriter().bytes(head);
  for (const b of inlineGeom) out.bytes(b);
  for (const b of inlineBuckets) out.bytes(b);
  const delta = out.bytes(dirSection).bytes(bucketSection).bytes(visitorsSection).finish();

  return {
    delta,
    stats: {
      baseTiles: baseEntries.length,
      targetTiles: targetEntries.length,
      unchangedTiles,
      changedTiles,
      addedTiles,
      removedTiles,
      unchangedBuckets,
      changedBuckets,
      baseBytes: baseBytes.length,
      targetBytes: targetBytes.length,
      deltaBytes: delta.length,
    },
  };
}

/**
 * Applies `deltaBytes` onto `baseBytes` to reconstruct the exact target `streets.bin`.
 */
export async function applyStreetsDelta(
  baseBytes: Uint8Array,
  deltaBytes: Uint8Array,
  deflate: Deflate,
): Promise<Uint8Array> {
  const baseHead = readStreetsMeta(baseBytes, baseBytes.length, `base ${STREETS_FILE}`);
  const deltaHead = readDeltaMeta(deltaBytes, deltaBytes.length, baseBytes.length);

  const [baseDirRaw, baseBucketsRaw, deltaDirRaw, deltaBucketsRaw, deltaVisitorsRaw] =
    await Promise.all([
      inflateNamed(
        baseBytes.subarray(baseHead.dirOffset, baseHead.dirOffset + baseHead.dirLen),
        `base ${STREETS_FILE} directory`,
      ),
      inflateNamed(
        baseBytes.subarray(baseHead.bucketsOffset, baseHead.bucketsOffset + baseHead.bucketsLen),
        `base ${STREETS_FILE} bucket table`,
      ),
      inflateNamed(
        deltaBytes.subarray(deltaHead.dirOffset, deltaHead.dirOffset + deltaHead.dirLen),
        `${STREETS_DELTA_FILE} directory`,
      ),
      inflateNamed(
        deltaBytes.subarray(
          deltaHead.bucketsOffset,
          deltaHead.bucketsOffset + deltaHead.bucketsLen,
        ),
        `${STREETS_DELTA_FILE} bucket table`,
      ),
      inflateNamed(
        deltaBytes.subarray(
          deltaHead.bucketsOffset + deltaHead.bucketsLen,
          deltaHead.bucketsOffset + deltaHead.bucketsLen + deltaHead.visitorsLen,
        ),
        `${STREETS_DELTA_FILE} visitors`,
      ),
    ]);

  const base = validateBaseLayout(
    decodeStreetDirectory(baseDirRaw),
    decodeBucketTable(baseBucketsRaw),
    baseHead.dirOffset,
    baseBytes.length,
    `base ${STREETS_FILE}`,
  );
  const { rows: deltaRows, geomEnd } = decodeDeltaDirectory(
    deltaDirRaw,
    base.tileMap,
    deltaHead.dirOffset,
  );
  const deltaBuckets = decodeDeltaBuckets(
    deltaBucketsRaw,
    base.bucketMap,
    geomEnd,
    deltaHead.dirOffset,
  );
  const visitors = decodeVisitors(deltaVisitorsRaw);

  const tiles = deltaRows.map((row) => ({
    tx: row.entry.tx,
    ty: row.entry.ty,
    block: (row.fromBase ? baseBytes : deltaBytes).subarray(
      row.srcOffset,
      row.srcOffset + row.srcLength,
    ),
    chains: row.entry.chains,
    reachE: row.entry.reachE,
    reachN: row.entry.reachN,
  }));
  const buckets = deltaBuckets.map((b) => ({
    bx: b.bx,
    by: b.by,
    block: (b.fromBase ? baseBytes : deltaBytes).subarray(b.srcOffset, b.srcOffset + b.length),
  }));

  return encodeStreetsFile(tiles, buckets, visitors, deflate);
}

/**
 * Opens a base `streets.bin` + `streets-delta.bin` pair as a standard `StreetStore`.
 */
export async function openDeltaStreetStore(
  baseBlob: Blob,
  deltaBlob: Blob,
  classes: readonly StreetClass[],
): Promise<StreetStore> {
  const [baseHeadBytes, deltaHeadBytes] = await Promise.all([
    readRange(baseBlob, 0, Math.min(STREETS_HEADER_BYTES, baseBlob.size), `base ${STREETS_FILE}`),
    readRange(
      deltaBlob,
      0,
      Math.min(STREETS_DELTA_HEADER_BYTES, deltaBlob.size),
      STREETS_DELTA_FILE,
    ),
  ]);
  const baseHead = readStreetsMeta(baseHeadBytes, baseBlob.size, `base ${STREETS_FILE}`);
  const deltaHead = readDeltaMeta(deltaHeadBytes, deltaBlob.size, baseBlob.size);

  const [baseDirRaw, baseBucketsRaw, deltaDirRaw, deltaBucketsRaw, deltaVisitorsRaw] =
    await Promise.all([
      readRange(
        baseBlob,
        baseHead.dirOffset,
        baseHead.dirLen,
        `base ${STREETS_FILE} directory`,
      ).then((b) => inflateNamed(b, `base ${STREETS_FILE} directory`)),
      readRange(
        baseBlob,
        baseHead.bucketsOffset,
        baseHead.bucketsLen,
        `base ${STREETS_FILE} bucket table`,
      ).then((b) => inflateNamed(b, `base ${STREETS_FILE} bucket table`)),
      readRange(
        deltaBlob,
        deltaHead.dirOffset,
        deltaHead.dirLen,
        `${STREETS_DELTA_FILE} directory`,
      ).then((b) => inflateNamed(b, `${STREETS_DELTA_FILE} directory`)),
      readRange(
        deltaBlob,
        deltaHead.bucketsOffset,
        deltaHead.bucketsLen,
        `${STREETS_DELTA_FILE} bucket table`,
      ).then((b) => inflateNamed(b, `${STREETS_DELTA_FILE} bucket table`)),
      readRange(
        deltaBlob,
        deltaHead.bucketsOffset + deltaHead.bucketsLen,
        deltaHead.visitorsLen,
        `${STREETS_DELTA_FILE} visitors`,
      ).then((b) => inflateNamed(b, `${STREETS_DELTA_FILE} visitors`)),
    ]);

  const baseEntries = decodeStreetDirectory(baseDirRaw);
  const baseBuckets = decodeBucketTable(baseBucketsRaw);
  const base = validateBaseLayout(
    baseEntries,
    baseBuckets,
    baseHead.dirOffset,
    baseBlob.size,
    `base ${STREETS_FILE}`,
  );

  const { rows, geomEnd } = decodeDeltaDirectory(deltaDirRaw, base.tileMap, deltaHead.dirOffset);
  const deltaBuckets = decodeDeltaBuckets(
    deltaBucketsRaw,
    base.bucketMap,
    geomEnd,
    deltaHead.dirOffset,
  );
  const visitorMap = decodeVisitors(deltaVisitorsRaw);

  const hilbert = new Float64Array(rows.length);
  rows.forEach((r, i) => {
    const h = hilbertIndex(r.entry.tx, r.entry.ty);
    if (i > 0 && h <= atIndex(hilbert, i - 1)) {
      throw new Error(
        `${STREETS_DELTA_FILE} ${tileName(r.entry.tx, r.entry.ty)}: directory is not in Hilbert order`,
      );
    }
    hilbert[i] = h;
  });

  const rowAt = (index: number): DeltaDirEntry => {
    const row = rows[index];
    if (!row)
      throw new RangeError(`${STREETS_DELTA_FILE}: tile index ${String(index)} is out of range`);
    return row;
  };
  const chainHome = (id: number, what: string): DeltaDirEntry => {
    if (!Number.isSafeInteger(id) || id < 0)
      throw new Error(`${what}: chain id ${String(id)} is not a chain id`);
    const [t, i] = splitChainId(id);
    const row = rows[t];
    if (!row) {
      throw new Error(
        `${what}: chain id ${String(id)} names tile ${String(t)} of ${String(rows.length)}`,
      );
    }
    if (i >= row.entry.chains) {
      throw new Error(
        `${what}: chain id ${String(id)} names chain ${String(i)} of ${String(row.entry.chains)} in ${tileName(row.entry.tx, row.entry.ty)}`,
      );
    }
    return row;
  };
  for (const [k, ids] of visitorMap) {
    const v = rows[k];
    if (!v) {
      throw new Error(
        `${STREETS_DELTA_FILE} visitors: tile index ${String(k)} is past ${String(rows.length)} tiles`,
      );
    }
    for (const id of ids)
      chainHome(id, `${STREETS_DELTA_FILE} visitors of ${tileName(v.entry.tx, v.entry.ty)}`);
  }

  const bucketAt = new Map<
    string,
    { fromBase: boolean; srcOffset: number; length: number; tiles: number[] }
  >();
  for (const b of deltaBuckets) {
    bucketAt.set(tileKey(b.bx, b.by), {
      fromBase: b.fromBase,
      srcOffset: b.srcOffset,
      length: b.length,
      tiles: [],
    });
  }
  const slotOf = new Int32Array(rows.length).fill(-1);
  rows.forEach((r, i) => {
    const [bx, by] = bucketOf(r.entry.tx, r.entry.ty);
    const b = bucketAt.get(tileKey(bx, by));
    if (b) {
      slotOf[i] = b.tiles.length;
      b.tiles.push(i);
    }
  });

  const tileWhat = (e: StreetDirEntry): string => `${STREETS_FILE} ${tileName(e.tx, e.ty)}`;
  const decodeBlock = async (
    index: number,
    row: DeltaDirEntry,
    block: Uint8Array,
  ): Promise<TileGeometry> => {
    const what = tileWhat(row.entry);
    const raw = await inflateNamed(block, what);
    try {
      return decodeTileGeometry(raw, index, row.entry, classes.length, what);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(msg.startsWith(what) ? msg : `${what}: ${msg}`, { cause: err });
    }
  };

  const namesCache = promiseLru<string, { tiles: TileNames[]; bytes: number }>({
    count: NAMES_CACHE_BUCKETS,
    bytes: NAMES_CACHE_BYTES,
    sizeOf: (v) => v.bytes,
  });

  return {
    tiles: rows.length,
    classes,
    entry: (index) => rowAt(index).entry,
    find(tx, ty) {
      if (!onHilbertGrid(tx, ty)) return -1;
      const h = hilbertIndex(tx, ty);
      let lo = 0;
      let hi = rows.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const m = atIndex(hilbert, mid);
        if (m === h) return mid;
        if (m < h) lo = mid + 1;
        else hi = mid - 1;
      }
      return -1;
    },
    homeTile(id) {
      const r = chainHome(id, STREETS_DELTA_FILE);
      return [r.entry.tx, r.entry.ty];
    },
    visitors(index) {
      rowAt(index);
      return [...(visitorMap.get(index) ?? [])];
    },
    async geometry(index) {
      const row = rowAt(index);
      const blob = row.fromBase ? baseBlob : deltaBlob;
      const block = await readRange(blob, row.srcOffset, row.srcLength, tileWhat(row.entry));
      return decodeBlock(index, row, block);
    },
    async geometryRun(from, to, only) {
      if (to < from) return [];
      const deltaSelected: number[] = [];
      const baseTargetByIndex = new Map<number, number>();
      const baseIndices: number[] = [];
      for (let i = from; i <= to; i++) {
        if (only && !only(i)) continue;
        const row = rowAt(i);
        if (row.fromBase) {
          baseIndices.push(row.baseIndex);
          baseTargetByIndex.set(row.baseIndex, i);
        } else {
          deltaSelected.push(i);
        }
      }

      const groups: Promise<TileGeometry[]>[] = [];

      if (deltaSelected.length > 0) {
        const first = rowAt(atIndex(deltaSelected, 0));
        const last = rowAt(atIndex(deltaSelected, deltaSelected.length - 1));
        const base = first.srcOffset;
        const span = last.srcOffset + last.srcLength - base;
        groups.push(
          readRange(
            deltaBlob,
            base,
            span,
            `${STREETS_DELTA_FILE} tiles ${String(from)}..${String(to)}`,
          ).then((all) =>
            Promise.all(
              deltaSelected.map((i) => {
                const row = rowAt(i);
                return decodeBlock(
                  i,
                  row,
                  all.subarray(row.srcOffset - base, row.srcOffset - base + row.srcLength),
                );
              }),
            ),
          ),
        );
      }

      const baseRuns = coalesceRuns(baseIndices, RUN_GAP_TILES);
      for (const [ba, bz] of baseRuns) {
        const aEntry = must(baseEntries[ba], `base tile ${String(ba)}`);
        const zEntry = must(baseEntries[bz], `base tile ${String(bz)}`);
        const runOff = aEntry.offset;
        const runSpan = zEntry.offset + zEntry.length - runOff;
        const picked: number[] = [];
        for (let bi = ba; bi <= bz; bi++) {
          const ti = baseTargetByIndex.get(bi);
          if (ti !== undefined) picked.push(ti);
        }
        groups.push(
          readRange(
            baseBlob,
            runOff,
            runSpan,
            `base ${STREETS_FILE} tiles ${String(ba)}..${String(bz)}`,
          ).then((all) =>
            Promise.all(
              picked.map((ti) => {
                const row = rowAt(ti);
                return decodeBlock(
                  ti,
                  row,
                  all.subarray(row.srcOffset - runOff, row.srcOffset - runOff + row.srcLength),
                );
              }),
            ),
          ),
        );
      }

      const batches = await Promise.all(groups);
      const out = batches.flat();
      out.sort((a, b) => cmpNum(a.index, b.index));
      return out;
    },
    async names(index) {
      const row = rowAt(index);
      const [bx, by] = bucketOf(row.entry.tx, row.entry.ty);
      const key = tileKey(bx, by);
      const b = bucketAt.get(key);
      if (!b) throw new Error(`${tileWhat(row.entry)}: no names block for bucket ${key}`);
      const what = (slot: number): string =>
        `${tileWhat(rowAt(atIndex(b.tiles, slot)).entry)} names`;
      const bucket = `${STREETS_FILE} bucket ${key} names`;
      const p = namesCache.get(key, async () => {
        const raw = await inflateNamed(
          await readRange(b.fromBase ? baseBlob : deltaBlob, b.srcOffset, b.length, bucket),
          bucket,
        );
        return decodeBucketNames(
          raw,
          b.tiles.map((i) => rowAt(i).entry),
          what,
          bucket,
        );
      });
      return atIndex((await p).tiles, atIndex(slotOf, index));
    },
  };
}
