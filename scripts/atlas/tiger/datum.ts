// scripts/atlas/tiger/datum.ts
// NAD27 -> NAD83 for 1992 TIGER/Line and the 1980 DIME files, and Old
// Hawaiian -> NAD83 for a shapefile whose .prj names the Old Hawaiian datum
// (2007's First Edition files four Hawaii counties that way) and for DIME's
// Honolulu (measured: dime-assemble.ts), using NOAA's NADCON grids as published
// for PROJ (us_noaa_conus.tif, us_noaa_alaska.tif, us_noaa_hawaii.tif; see
// data/SOURCE.md). The
// grids are cloud-optimised GeoTIFFs: two float32 planes (latitude offset, then
// longitude offset, arc-seconds, east positive), Deflate, floating-point
// predictor 3. The territory grids interleave the bands and may use tiles.
// Points are integer microdegrees in and out; bilinear interpolation, rounded.

import { atIndex, must } from "../../../apps/atlas/must.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import type { EditionYear } from "./disc.ts";
import { FAMILY } from "./layouts.ts";
import { isShpYear } from "./shp-years.ts";
import { isNhpnYear } from "../nhpn/sources.ts";

/**
 * 1992 (family F92) is filed in NAD27; every later release in NAD83, every
 * TIGER/Line shapefile year (2007–2025) and NHPN year (filed WGS84, read
 * as NAD83) included. A shapefile county whose
 * .prj names another datum is converted by what its .prj says, not by its
 * year (county-shp.ts, `oldHawaiianToNad83`).
 */
export function datumFor(year: EditionYear): "NAD27" | "NAD83" {
  if (isShpYear(year) || isNhpnYear(year)) return "NAD83";
  return FAMILY[year] === "F92" ? "NAD27" : "NAD83";
}

interface Grid {
  w: number;
  h: number;
  /** Top-left sample position and spacing, degrees. */
  lon0: number;
  lat0: number;
  dx: number;
  dy: number;
  lat: Float32Array;
  lon: Float32Array;
}

const TAG = {
  width: 256,
  height: 257,
  bits: 258,
  compression: 259,
  stripOffsets: 273,
  samplesPerPixel: 277,
  rowsPerStrip: 278,
  stripByteCounts: 279,
  planar: 284,
  predictor: 317,
  tileWidth: 322,
  tileHeight: 323,
  tileOffsets: 324,
  tileByteCounts: 325,
  sampleFormat: 339,
  pixelScale: 33550,
  tiepoint: 33922,
};

function parseGrid(file: string): Grid {
  const buf = readFileSync(join(import.meta.dir, "data", file));
  if (buf.toString("latin1", 0, 2) !== "II" || buf.readUInt16LE(2) !== 42) {
    throw new Error(`${file}: not a little-endian classic TIFF`);
  }
  const tags = new Map<number, number[]>();
  const ifd = buf.readUInt32LE(4);
  const n = buf.readUInt16LE(ifd);
  const SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 12: 8 };
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12;
    const tag = buf.readUInt16LE(e);
    const type = buf.readUInt16LE(e + 2);
    const count = buf.readUInt32LE(e + 4);
    const size = SIZE[type];
    if (!size) continue;
    let p = count * size <= 4 ? e + 8 : buf.readUInt32LE(e + 8);
    const vals: number[] = [];
    for (let k = 0; k < count; k++, p += size) {
      vals.push(
        type === 3
          ? buf.readUInt16LE(p)
          : type === 4
            ? buf.readUInt32LE(p)
            : type === 12
              ? buf.readDoubleLE(p)
              : atIndex(buf, p),
      );
    }
    tags.set(tag, vals);
  }
  const one = (t: number): number => {
    const v = tags.get(t)?.[0];
    if (v === undefined) throw new Error(`${file}: missing TIFF tag ${String(t)}`);
    return v;
  };
  const w = one(TAG.width);
  const h = one(TAG.height);
  const spp = one(TAG.samplesPerPixel);
  if (
    spp !== 2 ||
    ![1, 2].includes(one(TAG.planar)) ||
    one(TAG.compression) !== 8 ||
    one(TAG.predictor) !== 3 ||
    one(TAG.sampleFormat) !== 3 ||
    one(TAG.bits) !== 32
  ) {
    throw new Error(`${file}: not a 2-plane float32 deflate/predictor-3 grid`);
  }
  // NADCON 4 stores separate band strips. The regional NADCON 5 files
  // interleave both samples, in strips or padded 256 × 256 tiles.
  const stride = one(TAG.planar) === 1 ? spp : 1;
  const tiled = tags.has(TAG.tileWidth);
  const blockWidth = tiled ? one(TAG.tileWidth) : w;
  const blockHeight = tiled ? one(TAG.tileHeight) : one(TAG.rowsPerStrip);
  const across = Math.ceil(w / blockWidth);
  const perBand = across * Math.ceil(h / blockHeight);
  const offsets = must(tags.get(tiled ? TAG.tileOffsets : TAG.stripOffsets), "grid block offsets");
  const counts = must(
    tags.get(tiled ? TAG.tileByteCounts : TAG.stripByteCounts),
    "grid block sizes",
  );
  const planes = [new Float32Array(w * h), new Float32Array(w * h)];
  const scratch = new DataView(new ArrayBuffer(4));
  for (const [block, offset] of offsets.entries()) {
    const raw = inflateSync(buf.subarray(offset, offset + atIndex(counts, block)));
    const x0 = (block % across) * blockWidth;
    const y0 = Math.floor((block % perBand) / across) * blockHeight;
    const samples = blockWidth * stride;
    for (let y = 0; y < Math.min(blockHeight, h - y0); y++) {
      const row = raw.subarray(y * samples * 4, (y + 1) * samples * 4);
      for (let k = stride; k < row.length; k++)
        row[k] = (atIndex(row, k) + atIndex(row, k - stride)) & 0xff;
      for (let x = 0; x < Math.min(blockWidth, w - x0); x++) {
        for (let channel = 0; channel < stride; channel++) {
          const i = x * stride + channel;
          for (let byte = 0; byte < 4; byte++)
            scratch.setUint8(byte, atIndex(row, i + byte * samples));
          const band = stride === 1 ? Math.floor(block / perBand) : channel;
          atIndex(planes, band)[(y0 + y) * w + x0 + x] = scratch.getFloat32(0);
        }
      }
    }
  }
  const scale = must(tags.get(TAG.pixelScale), "tags.get(TAG.pixelScale)");
  const tie = must(tags.get(TAG.tiepoint), "tags.get(TAG.tiepoint)");
  return {
    w,
    h,
    lon0: atIndex(tie, 3),
    lat0: atIndex(tie, 4),
    dx: atIndex(scale, 0),
    dy: atIndex(scale, 1),
    lat: atIndex(planes, 0),
    lon: atIndex(planes, 1),
  };
}

let grids: Grid[] | undefined;
function loaded(): Grid[] {
  return (grids ??= [parseGrid("us_noaa_conus.tif"), parseGrid("us_noaa_alaska.tif")]);
}

let hawaii: Grid | undefined;
function hawaiiGrid(): Grid {
  return (hawaii ??= parseGrid("us_noaa_hawaii.tif"));
}

const NO_DATA = (v: number) => !Number.isFinite(v) || Math.abs(v) > 1000;

function shiftIn(g: Grid, lon: number, lat: number): [number, number] | null {
  const fx = (lon - g.lon0) / g.dx;
  const fy = (g.lat0 - lat) / g.dy;
  if (fx < 0 || fy < 0 || fx > g.w - 1 || fy > g.h - 1) return null;
  const x0 = Math.min(Math.floor(fx), g.w - 2);
  const y0 = Math.min(Math.floor(fy), g.h - 2);
  const tx = fx - x0;
  const ty = fy - y0;
  const at = (p: Float32Array, x: number, y: number) => atIndex(p, y * g.w + x);
  const mix = (p: Float32Array): number => {
    const v = [at(p, x0, y0), at(p, x0 + 1, y0), at(p, x0, y0 + 1), at(p, x0 + 1, y0 + 1)];
    if (v.some(NO_DATA)) {
      throw new Error(`NADCON: no data at (${String(lon)}, ${String(lat)})`);
    }
    return (
      atIndex(v, 0) * (1 - tx) * (1 - ty) +
      atIndex(v, 1) * tx * (1 - ty) +
      atIndex(v, 2) * (1 - tx) * ty +
      atIndex(v, 3) * tx * ty
    );
  };
  // Arc-seconds -> microdegrees: 1e6 / 3600.
  return [(mix(g.lon) * 1e6) / 3600, (mix(g.lat) * 1e6) / 3600];
}

/**
 * Shift a NAD27 point to NAD83. Input and output are integer microdegrees.
 * Identity outside both grids; throws on a point inside a grid whose cell has
 * no data.
 */
export function nad27ToNad83(lon: number, lat: number): [number, number] {
  return nad27ToNad83Covered(lon, lat) ?? [lon, lat];
}

/**
 * `nad27ToNad83` where the CONUS or Alaska grid covers the point, else null
 * (the 1980 DIME build fails on a node no grid shifts).
 */
export function nad27ToNad83Covered(lon: number, lat: number): [number, number] | null {
  for (const g of loaded()) {
    // Alaska's grid starts west of -180; its Aleutian points may arrive as +lon.
    const s =
      shiftIn(g, lon / 1e6, lat / 1e6) ?? (lon > 0 ? shiftIn(g, lon / 1e6 - 360, lat / 1e6) : null);
    if (s) return [Math.round(lon + s[0]), Math.round(lat + s[1])];
  }
  return null;
}

/** Whether a point (integer microdegrees) lies inside NADCON's Hawaii grid. */
export function inHawaiiGrid(lon: number, lat: number): boolean {
  const g = hawaiiGrid();
  const fx = (lon / 1e6 - g.lon0) / g.dx;
  const fy = (g.lat0 - lat / 1e6) / g.dy;
  return fx >= 0 && fy >= 0 && fx <= g.w - 1 && fy <= g.h - 1;
}

/**
 * Shift an Old Hawaiian datum point to NAD83 (NADCON's Hawaii grid, bilinear).
 * Input and output are integer microdegrees. Unlike `nad27ToNad83`, a point
 * outside the grid (-161 to -154 east, 18 to 23 north) throws: an Old
 * Hawaiian coordinate anywhere else has no shift to give it.
 */
export function oldHawaiianToNad83(lon: number, lat: number): [number, number] {
  const s = shiftIn(hawaiiGrid(), lon / 1e6, lat / 1e6);
  if (!s)
    throw new Error(
      `NADCON: (${String(lon / 1e6)}, ${String(lat / 1e6)}) is outside the Old Hawaiian grid`,
    );
  return [Math.round(lon + s[0]), Math.round(lat + s[1])];
}

/** The regional horizontal grids use degrees east and arc-second offsets to NAD83. */
const territoryFiles = {
  Guam1963: "us_noaa_nadcon5_gu63_nad83_1993_guamcnmi.tif",
  AmericanSamoa1962: "us_noaa_nadcon5_as62_nad83_1993_as.tif",
  PuertoRico: "us_noaa_nadcon5_pr40_nad83_1986_prvi.tif",
};
export type TerritoryDatum = keyof typeof territoryFiles;
const territoryGrids = new Map<TerritoryDatum, Grid>();

export function territoryToNad83(
  datum: TerritoryDatum,
  lon: number,
  lat: number,
): [number, number] {
  let g = territoryGrids.get(datum);
  if (!g) {
    g = parseGrid(territoryFiles[datum]);
    territoryGrids.set(datum, g);
  }
  const x = lon / 1e6;
  const wrapped = x - 360 * Math.floor((x - g.lon0) / 360);
  const offset = shiftIn(g, wrapped, lat / 1e6);
  if (!offset)
    throw new Error(
      `${datum}: coordinate outside its NADCON grid: ${String(x)}, ${String(lat / 1e6)}`,
    );
  return [Math.round(lon + offset[0]), Math.round(lat + offset[1])];
}

/** Outlying islands whose early Census metadata gives no usable local datum. */
export function unknownIslandDatum(countyFips: string): boolean {
  return ["60030", "60040", "69085"].includes(countyFips);
}
