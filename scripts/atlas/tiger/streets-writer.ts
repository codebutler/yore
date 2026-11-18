// scripts/atlas/tiger/streets-writer.ts
// streets.bin written in bounded memory: the street pass (street-pass.ts)
// hands each tile's geometry block and each bucket's names block over as it
// makes them, in any order; they are spooled to one work file, and `finish`
// writes the file in directory order. The bytes equal `encodeStreetsFile` of
// the same blocks (street-pass.test.ts), so the in-memory encoder stays the
// format's one definition.

import { closeSync, openSync, readSync, writeSync } from "node:fs";
import { atIndex } from "../../../apps/atlas/must.ts";
import type { Deflate } from "../../../apps/atlas/tiger/codec.ts";
import {
  BUCKET_TILES,
  encodeBucketTable,
  encodeStreetDirectory,
  encodeStreetsHeader,
  encodeVisitors,
  STREETS_FILE,
  STREETS_HEADER_BYTES,
  type StreetDirEntry,
} from "../../../apps/atlas/tiger/streets.ts";

/**
 * The order names blocks are written in: by the directory index of each
 * bucket's first tile, so they follow the geometry's Hilbert order. A bucket
 * with no tile is refused (nothing could read it).
 */
export function nameBlockOrder<B extends { bx: number; by: number }>(
  tiles: { index: number; tx: number; ty: number }[],
  buckets: B[],
): B[] {
  const first = new Map<string, number>();
  for (const t of tiles) {
    const k = `${String(Math.floor(t.tx / BUCKET_TILES))},${String(Math.floor(t.ty / BUCKET_TILES))}`;
    const have = first.get(k);
    if (have === undefined || t.index < have) first.set(k, t.index);
  }
  const at = (b: B): number => {
    const i = first.get(`${String(b.bx)},${String(b.by)}`);
    if (i === undefined)
      throw new Error(
        `${STREETS_FILE}: names block for bucket ${String(b.bx)},${String(b.by)} has no tile`,
      );
    return i;
  };
  return [...buckets].sort((a, b) => at(a) - at(b));
}

interface TileRow {
  index: number;
  tx: number;
  ty: number;
  at: number;
  length: number;
  chains: number;
  reachE: number;
  reachN: number;
}

interface NamesRow {
  bx: number;
  by: number;
  at: number;
  length: number;
}

export class StreetsWriter {
  readonly #path: string;
  readonly #fd: number;
  #offset = 0;
  readonly #tiles: TileRow[] = [];
  readonly #names: NamesRow[] = [];
  /** Visitors as (visited index, chain id) pairs. */
  #visitors = new Float64Array(1024);
  #visitorCount = 0;

  /** `workPath`: the spool file (created, overwritten). */
  constructor(workPath: string) {
    this.#path = workPath;
    this.#fd = openSync(workPath, "w");
  }

  #spool(block: Uint8Array): number {
    const at = this.#offset;
    writeSync(this.#fd, block);
    this.#offset += block.length;
    return at;
  }

  tile(
    index: number,
    tx: number,
    ty: number,
    block: Uint8Array,
    chains: number,
    reachE: number,
    reachN: number,
  ): void {
    const at = this.#spool(block);
    this.#tiles.push({ index, tx, ty, at, length: block.length, chains, reachE, reachN });
  }

  names(bx: number, by: number, block: Uint8Array): void {
    const at = this.#spool(block);
    this.#names.push({ bx, by, at, length: block.length });
  }

  visitor(visitedIndex: number, id: number): void {
    if (this.#visitorCount * 2 + 2 > this.#visitors.length) {
      const next = new Float64Array(this.#visitors.length * 2);
      next.set(this.#visitors);
      this.#visitors = next;
    }
    this.#visitors[this.#visitorCount * 2] = visitedIndex;
    this.#visitors[this.#visitorCount * 2 + 1] = id;
    this.#visitorCount++;
  }

  /** Writes streets.bin to `outPath`; closes the spool. */
  finish(outPath: string, deflate: Deflate): { bytes: number; namesBytes: number } {
    closeSync(this.#fd);
    const tiles = [...this.#tiles].sort((a, b) => a.index - b.index);
    tiles.forEach((t, i) => {
      if (t.index !== i)
        throw new Error(
          `${STREETS_FILE}: tile index ${String(t.index)} at position ${String(i)} (an index is missing or repeated)`,
        );
    });
    const names = nameBlockOrder(tiles, this.#names);
    const byTile = new Map<number, number[]>();
    for (let i = 0; i < this.#visitorCount; i++) {
      const k = atIndex(this.#visitors, 2 * i);
      if (k >= tiles.length)
        throw new Error(
          `${STREETS_FILE} visitors: tile index ${String(k)} is past ${String(tiles.length)} tiles`,
        );
      const list = byTile.get(k);
      const id = atIndex(this.#visitors, 2 * i + 1);
      if (list) list.push(id);
      else byTile.set(k, [id]);
    }

    let at = STREETS_HEADER_BYTES;
    const entries: StreetDirEntry[] = tiles.map((t) => {
      const e = {
        tx: t.tx,
        ty: t.ty,
        offset: at,
        length: t.length,
        chains: t.chains,
        reachE: t.reachE as StreetDirEntry["reachE"],
        reachN: t.reachN as StreetDirEntry["reachN"],
      };
      at += t.length;
      return e;
    });
    const dir = encodeStreetDirectory(entries, deflate);
    const table = encodeBucketTable(
      names.map((b) => ({ bx: b.bx, by: b.by, length: b.length })),
      deflate,
    );
    const vis = encodeVisitors(byTile, deflate);
    let namesBytes = 0;
    for (const b of names) namesBytes += b.length;
    const dirOffset = at + namesBytes;

    const src = openSync(this.#path, "r");
    const dst = openSync(outPath, "w");
    try {
      let size = 0;
      const put = (b: Uint8Array): void => {
        writeSync(dst, b);
        size += b.length;
      };
      const copy = (from: number, length: number, what: string): void => {
        const buf = new Uint8Array(length);
        if (readSync(src, buf, 0, length, from) !== length)
          throw new Error(`${STREETS_FILE} spool: short read of ${what}`);
        put(buf);
      };
      put(encodeStreetsHeader(dirOffset, dir.length, table.length, vis.length));
      for (const t of tiles) copy(t.at, t.length, `tile ${String(t.tx)},${String(t.ty)}`);
      for (const b of names) copy(b.at, b.length, `bucket ${String(b.bx)},${String(b.by)} names`);
      put(dir);
      put(table);
      put(vis);
      return { bytes: size, namesBytes };
    } finally {
      closeSync(src);
      closeSync(dst);
    }
  }
}
