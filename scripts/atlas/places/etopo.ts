// ETOPO1 (ice surface, grid-registered, 1 arc minute; spec ruling 6) cut
// into the Places disc's 1° elevation cells. The grid is one int16 raster,
// little-endian, north row first: NCOLS × NROWS samples, sample (r, c) at
// lat = top − r/spd, lon = left + c/spd (`etopo1_ice_g_i2.hdr`: 21601 ×
// 10801, centres from −180, −90, 1/60°). It is 467 MB, so it is read as a
// stream: `EtopoWindow` takes its bytes in any chunks and keeps only the
// rows and columns the wanted cells cover.
//
// A cell (west, south) holds (spd+1)² samples, rows from lat south+1 down to
// south and columns from lon west to west+1, edges shared with its
// neighbours (the format's layout, apps/atlas/places/format.ts). A cell the
// grid does not reach is an error. Pure and headless.

import type { ElevationCell } from "../../../apps/atlas/places/format.ts";

export interface GridSpec {
  ncols: number;
  nrows: number;
  /** Samples per degree. */
  spd: number;
  /** The first column's longitude and the first row's latitude. */
  left: number;
  top: number;
}

/** ETOPO1's header, as checked against the mirrored `.hdr`. */
export const ETOPO1: GridSpec = { ncols: 21601, nrows: 10801, spd: 60, left: -180, top: 90 };

/** The `.hdr` fields the window relies on, checked against `spec`. */
export function checkHeader(hdr: string, spec: GridSpec): void {
  const v = new Map<string, string>();
  for (const line of hdr.split(/\r?\n/)) {
    const [k, val] = line.trim().split(/\s+/);
    if (k && val) v.set(k.toUpperCase(), val);
  }
  const want: [string, number | string][] = [
    ["NCOLS", spec.ncols],
    ["NROWS", spec.nrows],
    ["XLLCENTER", spec.left],
    ["YLLCENTER", spec.top - (spec.nrows - 1) / spec.spd],
    ["BYTEORDER", "LSBFIRST"],
    ["NUMBERTYPE", "2_BYTE_INTEGER"],
    ["ZUNITS", "METERS"],
  ];
  for (const [k, w] of want) {
    const got = v.get(k);
    const ok =
      typeof w === "number" ? got !== undefined && Math.abs(Number(got) - w) < 1e-6 : got === w;
    if (!ok) throw new Error(`etopo: header ${k} is ${String(got)}, expected ${String(w)}`);
  }
  const cell = Number(v.get("CELLSIZE"));
  if (!(Math.abs(cell - 1 / spec.spd) < 1e-9))
    throw new Error(`etopo: CELLSIZE ${String(v.get("CELLSIZE"))}, expected 1/${String(spec.spd)}`);
}

export class EtopoWindow {
  readonly #spec: GridSpec;
  readonly #rowBytes: number;
  /** Per grid row, the cells it fills: [cell index, row within the cell]. */
  readonly #rows = new Map<number, [number, number][]>();
  readonly #cells: ElevationCell[];
  readonly #cols: number[];
  #row = 0;
  #pending = new Uint8Array(0);

  constructor(cells: readonly [number, number][], spec: GridSpec = ETOPO1) {
    this.#spec = spec;
    this.#rowBytes = spec.ncols * 2;
    const side = spec.spd + 1;
    this.#cells = cells.map(([west, south]) => ({
      west,
      south,
      samples: new Int16Array(side * side),
    }));
    this.#cols = cells.map(([west]) => Math.round((west - spec.left) * spec.spd));
    cells.forEach(([west, south], k) => {
      const c0 = Math.round((west - spec.left) * spec.spd);
      const r0 = Math.round((spec.top - (south + 1)) * spec.spd);
      if (c0 < 0 || c0 + spec.spd >= spec.ncols || r0 < 0 || r0 + spec.spd >= spec.nrows)
        throw new Error(`etopo: cell ${String(west)},${String(south)} is outside the grid`);
      for (let y = 0; y <= spec.spd; y++) {
        const list = this.#rows.get(r0 + y);
        if (list) list.push([k, y]);
        else this.#rows.set(r0 + y, [[k, y]]);
      }
    });
  }

  /** Takes the grid's next bytes. */
  push(chunk: Uint8Array): void {
    let buf = chunk;
    if (this.#pending.length) {
      buf = new Uint8Array(this.#pending.length + chunk.length);
      buf.set(this.#pending);
      buf.set(chunk, this.#pending.length);
    }
    let at = 0;
    while (buf.length - at >= this.#rowBytes) {
      this.#take(buf.subarray(at, at + this.#rowBytes));
      at += this.#rowBytes;
    }
    this.#pending = buf.slice(at);
  }

  #take(row: Uint8Array): void {
    const list = this.#rows.get(this.#row++);
    if (!list) return;
    const dv = new DataView(row.buffer, row.byteOffset, row.byteLength);
    const side = this.#spec.spd + 1;
    for (const [k, y] of list) {
      const cell = this.#cells[k];
      const c0 = this.#cols[k];
      if (!cell || c0 === undefined) continue;
      for (let x = 0; x < side; x++) cell.samples[y * side + x] = dv.getInt16((c0 + x) * 2, true);
    }
  }

  /** The cells, once every row has arrived. */
  finish(): ElevationCell[] {
    if (this.#row !== this.#spec.nrows || this.#pending.length)
      throw new Error(
        `etopo: read ${String(this.#row)} of ${String(this.#spec.nrows)} rows (${String(this.#pending.length)} bytes left over)`,
      );
    return this.#cells;
  }
}
