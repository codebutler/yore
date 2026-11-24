// scripts/atlas/tiger/datum.ts
// NAD27 -> NAD83 for 1992 TIGER/Line and the 1980 DIME files, and Old
// Hawaiian -> NAD83 for a shapefile whose .prj names the Old Hawaiian datum
// (2007's First Edition files four Hawaii counties that way) and for DIME's
// Honolulu (measured: dime-assemble.ts), using NOAA's NADCON grids as published
// for PROJ (us_noaa_conus.tif, us_noaa_alaska.tif, us_noaa_hawaii.tif; see
// data/SOURCE.md). The
// grids are cloud-optimised GeoTIFFs: two float32 planes (latitude offset, then
// longitude offset, arc-seconds, east positive), Deflate, floating-point
// predictor 3, one strip per plane. This is a minimal reader for exactly that.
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
    one(TAG.planar) !== 2 ||
    one(TAG.compression) !== 8 ||
    one(TAG.predictor) !== 3 ||
    one(TAG.sampleFormat) !== 3 ||
    one(TAG.bits) !== 32
  ) {
    throw new Error(`${file}: not a 2-plane float32 deflate/predictor-3 grid`);
  }
  const rps = one(TAG.rowsPerStrip);
  const stripsPerPlane = Math.ceil(h / rps);
  const offsets = must(tags.get(TAG.stripOffsets), "tags.get(TAG.stripOffsets)");
  const counts = must(tags.get(TAG.stripByteCounts), "tags.get(TAG.stripByteCounts)");
  const planes: Float32Array[] = [];
  for (let band = 0; band < spp; band++) {
    const plane = new Float32Array(w * h);
    for (let s = 0; s < stripsPerPlane; s++) {
      const idx = band * stripsPerPlane + s;
      const raw = inflateSync(
        buf.subarray(atIndex(offsets, idx), atIndex(offsets, idx) + atIndex(counts, idx)),
      );
      const rows = Math.min(rps, h - s * rps);
      const rowBytes = w * 4;
      for (let r = 0; r < rows; r++) {
        const row = raw.subarray(r * rowBytes, (r + 1) * rowBytes);
        // Predictor 3: bytes are delta-coded across the row, and laid out
        // most-significant byte plane first.
        for (let k = 1; k < rowBytes; k++) row[k] = (atIndex(row, k) + atIndex(row, k - 1)) & 0xff;
        for (let x = 0; x < w; x++) {
          const bits =
            ((atIndex(row, x) << 24) |
              (atIndex(row, w + x) << 16) |
              (atIndex(row, 2 * w + x) << 8) |
              atIndex(row, 3 * w + x)) >>>
            0;
          const b = new DataView(new ArrayBuffer(4));
          b.setUint32(0, bits);
          plane[(s * rps + r) * w + x] = b.getFloat32(0);
        }
      }
    }
    planes.push(plane);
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
      throw new Error(`NADCON: no data at (${String(lon / 1e6)}, ${String(lat / 1e6)})`);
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
