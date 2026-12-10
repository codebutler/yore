#!/usr/bin/env bun
// Fetches the USGS Historical Topographic Map Collection (HTMC) 1:250,000
// GeoTIFF catalog, warps each unique `(quad, year)` sheet onto its EPSG:4326
// neatline, stitches `z=4` regional overviews, and writes a streaming `ATT1`
// ISO (`data/atlas/_dist/atlas-topo.iso`) within the CD budget.

/** @import { HtmcSheet } from "./topo/htmc.ts" */
/** @import { TopoTileFileEntry } from "./build-topo-disc.mjs" */

import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { writeTopoDiscFromFiles } from "./build-topo-disc.mjs";
import {
  dedupeHtmcByQuadYear,
  filterHtmcSeries,
  HTMC_250K_SCALE,
  overviewCellsForSheets,
  parseHtmcCsv,
  topoTilePixelSize,
} from "./topo/htmc.ts";

const execFileAsync = promisify(execFile);

export const HTMC_METADATA_ZIP_URL =
  "https://prd-tnm.s3.amazonaws.com/StagedProducts/Maps/Metadata/historicaltopo.zip";
export const CD_BUDGET_BYTES = 700_000_000;

/**
 * Computes `gdal_translate` arguments to normalize 1-band GeoTIFFs (paletted or
 * grayscale) to 3-band RGB VRTs before warping; returns `null` when `srcPath`
 * already has >= 3 bands.
 * @param {{ srcPath: string, vrtPath: string, bandCount: number, hasColorTable: boolean }} opts
 * @returns {string[] | null}
 */
export function buildGdalExpandArgs(opts) {
  const { srcPath, vrtPath, bandCount, hasColorTable } = opts;
  if (bandCount === 1 && hasColorTable) {
    return ["-q", "-of", "VRT", "-expand", "rgb", srcPath, vrtPath];
  }
  if (bandCount === 1) {
    return ["-q", "-of", "VRT", "-b", "1", "-b", "1", "-b", "1", srcPath, vrtPath];
  }
  return null;
}

/**
 * Computes `gdalwarp` arguments to project `srcPath` cleanly onto its
 * EPSG:4326 neatline bbox `[west, south, east, north]` at `[width, height]`.
 * @param {{
 *   srcPath: string,
 *   dstPath: string,
 *   west: number,
 *   south: number,
 *   east: number,
 *   north: number,
 *   width: number,
 *   height: number,
 * }} opts
 * @returns {string[]}
 */
export function buildGdalWarpArgs(opts) {
  return [
    "-q",
    "-overwrite",
    "-t_srs",
    "EPSG:4326",
    "-te",
    String(opts.west),
    String(opts.south),
    String(opts.east),
    String(opts.north),
    "-ts",
    String(opts.width),
    String(opts.height),
    "-r",
    "bilinear",
    "-dstnodata",
    "255",
    opts.srcPath,
    opts.dstPath,
  ];
}

/**
 * Computes `gdal_translate` arguments to encode the first 3 RGB bands as JPEG.
 * @param {{ srcPath: string, dstPath: string, quality: number }} opts
 * @returns {string[]}
 */
export function buildGdalJpegArgs(opts) {
  return [
    "-q",
    "-of",
    "JPEG",
    "-co",
    `QUALITY=${String(opts.quality)}`,
    "-b",
    "1",
    "-b",
    "2",
    "-b",
    "3",
    opts.srcPath,
    opts.dstPath,
  ];
}

/**
 * Parses CLI flags for `fetch-htmc-tiles.mjs`.
 * @param {readonly string[]} argv
 */
export function parseCliArgs(argv) {
  /** @type {{
   *   out: string,
   *   workDir?: string,
   *   states: string[],
   *   maxSheets?: number,
   *   pxPerDeg: number,
   *   quality: number,
   *   jobs: number,
   *   maxBytes: number,
   *   overviews: boolean,
   * }} */
  const opts = {
    out: "data/atlas/_dist/atlas-topo.iso",
    states: [],
    pxPerDeg: 400,
    quality: 72,
    jobs: 4,
    maxBytes: CD_BUDGET_BYTES,
    overviews: true,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--out") {
      const v = argv[++i];
      if (!v) throw new Error("--out requires a path");
      opts.out = v;
    } else if (a === "--work-dir") {
      const v = argv[++i];
      if (!v) throw new Error("--work-dir requires a path");
      opts.workDir = v;
    } else if (a === "--states") {
      const v = argv[++i];
      if (v === undefined) throw new Error("--states requires a comma-separated list");
      opts.states = v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (a === "--max-sheets") {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n <= 0) throw new Error("--max-sheets must be a positive int");
      opts.maxSheets = n;
    } else if (a === "--px-per-deg") {
      const n = Number(argv[++i]);
      if (!Number.isFinite(n) || n <= 0) throw new Error("--px-per-deg must be positive");
      opts.pxPerDeg = n;
    } else if (a === "--quality") {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 10 || n > 100) {
        throw new Error("--quality must be an integer 10..100");
      }
      opts.quality = n;
    } else if (a === "--jobs") {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n <= 0) throw new Error("--jobs must be a positive integer");
      opts.jobs = n;
    } else if (a === "--max-bytes") {
      const n = Number(argv[++i]);
      if (!Number.isFinite(n) || n <= 0) throw new Error("--max-bytes must be positive");
      opts.maxBytes = n;
    } else if (a === "--no-overviews") {
      opts.overviews = false;
    } else {
      throw new Error(`unknown argument ${String(a)}`);
    }
  }

  return opts;
}

/**
 * Downloads `url` to `destPath` with up to 3 attempts and exponential backoff.
 * @param {string} url
 * @param {string} destPath
 */
async function downloadWithRetry(url, destPath) {
  const partPath = `${destPath}.part`;
  mkdirSync(dirname(destPath), { recursive: true });
  /** @type {unknown} */
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    rmSync(partPath, { force: true });
    try {
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`HTTP ${String(res.status)} ${res.statusText} for ${url}`);
      }
      const buf = new Uint8Array(await res.arrayBuffer());
      writeFileSync(partPath, buf);
      renameSync(partPath, destPath);
      return;
    } catch (err) {
      lastErr = err;
      rmSync(partPath, { force: true });
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 1000 * attempt * attempt));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/**
 * Inspects GeoTIFF band count & palette presence using `gdalinfo -json`.
 * @param {string} tifPath
 * @returns {Promise<{ bandCount: number, hasColorTable: boolean }>}
 */
async function inspectGdalBands(tifPath) {
  const { stdout } = await execFileAsync("gdalinfo", ["-json", tifPath], {
    maxBuffer: 16 * 1024 * 1024,
  });
  const parsed = /** @type {unknown} */ (JSON.parse(stdout));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`gdalinfo returned unexpected payload for ${tifPath}`);
  }
  const obj = /** @type {Record<string, unknown>} */ (parsed);
  const rawBands = obj.bands;
  if (!Array.isArray(rawBands) || rawBands.length === 0) {
    throw new Error(`gdalinfo found no raster bands in ${tifPath}`);
  }
  const bands = /** @type {readonly unknown[]} */ (rawBands);
  const first = bands[0];
  let hasColorTable = false;
  if (first && typeof first === "object" && !Array.isArray(first)) {
    const firstObj = /** @type {Record<string, unknown>} */ (first);
    hasColorTable = firstObj.colorTable !== undefined && firstObj.colorTable !== null;
  }
  return { bandCount: bands.length, hasColorTable };
}

/**
 * Downloads a single HTMC GeoTIFF (if needed), normalizes to RGB, warps to
 * EPSG:4326 neatline, writes a compressed JPEG tile, and removes temp files.
 * @param {HtmcSheet} sheet
 * @param {string} workDir
 * @param {number} pxPerDeg
 * @param {number} quality
 * @returns {Promise<TopoTileFileEntry>}
 */
async function buildSheetTile(sheet, workDir, pxPerDeg, quality) {
  const outJpg = join(workDir, "z6", `${sheet.scanId}.jpg`);
  mkdirSync(dirname(outJpg), { recursive: true });
  if (!existsSync(outJpg)) {
    const tmp = mkdtempSync(join(workDir, `tmp-${sheet.scanId}-`));
    const rawTif = join(tmp, "raw.tif");
    const expandVrt = join(tmp, "expand.vrt");
    const warpTif = join(tmp, "warp.tif");
    const jpgPart = `${outJpg}.part`;
    rmSync(jpgPart, { force: true });
    try {
      await downloadWithRetry(sheet.downloadUrl, rawTif);
      const { bandCount, hasColorTable } = await inspectGdalBands(rawTif);
      const expandArgs = buildGdalExpandArgs({
        srcPath: rawTif,
        vrtPath: expandVrt,
        bandCount,
        hasColorTable,
      });
      let warpInput = rawTif;
      if (expandArgs) {
        await execFileAsync("gdal_translate", expandArgs);
        warpInput = expandVrt;
      }
      const [width, height] = topoTilePixelSize(
        sheet.west,
        sheet.south,
        sheet.east,
        sheet.north,
        pxPerDeg,
      );
      await execFileAsync(
        "gdalwarp",
        buildGdalWarpArgs({
          srcPath: warpInput,
          dstPath: warpTif,
          west: sheet.west,
          south: sheet.south,
          east: sheet.east,
          north: sheet.north,
          width,
          height,
        }),
      );
      await execFileAsync(
        "gdal_translate",
        buildGdalJpegArgs({ srcPath: warpTif, dstPath: jpgPart, quality }),
      );
      renameSync(jpgPart, outJpg);
    } finally {
      rmSync(jpgPart, { force: true });
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  return {
    z: 6,
    west: sheet.west,
    south: sheet.south,
    east: sheet.east,
    north: sheet.north,
    year: sheet.year,
    scale: sheet.scale,
    sheet: sheet.mapName || sheet.scanId,
    mime: 1,
    filePath: outJpg,
  };
}

/**
 * Stitches z=4 regional 8x4 degree overviews from successfully rendered z=6 sheets.
 * @param {readonly HtmcSheet[]} builtSheets
 * @param {string} workDir
 * @param {number} quality
 * @returns {Promise<TopoTileFileEntry[]>}
 */
async function buildOverviewTiles(builtSheets, workDir, quality) {
  const cells = overviewCellsForSheets(builtSheets, 8, 4);
  /** @type {TopoTileFileEntry[]} */
  const entries = [];
  const z4Dir = join(workDir, "z4");
  mkdirSync(z4Dir, { recursive: true });

  for (const cell of cells) {
    const slug = `${String(cell.west)}_${String(cell.south)}`;
    const outJpg = join(z4Dir, `ov_${slug}.jpg`);
    if (!existsSync(outJpg)) {
      const tmp = mkdtempSync(join(workDir, `tmp-ov-`));
      const jpgPart = `${outJpg}.part`;
      try {
        /** @type {string[]} */
        const vrtPaths = [];
        for (const s of cell.sheets) {
          const srcJpg = join(workDir, "z6", `${s.scanId}.jpg`);
          if (!existsSync(srcJpg)) continue;
          const vrt = join(tmp, `${s.scanId}.vrt`);
          await execFileAsync("gdal_translate", [
            "-q",
            "-of",
            "VRT",
            "-a_srs",
            "EPSG:4326",
            "-a_ullr",
            String(s.west),
            String(s.north),
            String(s.east),
            String(s.south),
            srcJpg,
            vrt,
          ]);
          vrtPaths.push(vrt);
        }
        if (vrtPaths.length === 0) continue;
        const mosaicVrt = join(tmp, "mosaic.vrt");
        const warpedTif = join(tmp, "ov.tif");
        await execFileAsync("gdalbuildvrt", ["-q", "-overwrite", mosaicVrt, ...vrtPaths]);
        await execFileAsync(
          "gdalwarp",
          buildGdalWarpArgs({
            srcPath: mosaicVrt,
            dstPath: warpedTif,
            west: cell.west,
            south: cell.south,
            east: cell.east,
            north: cell.north,
            width: 640,
            height: 320,
          }),
        );
        await execFileAsync(
          "gdal_translate",
          buildGdalJpegArgs({ srcPath: warpedTif, dstPath: jpgPart, quality }),
        );
        renameSync(jpgPart, outJpg);
      } finally {
        rmSync(jpgPart, { force: true });
        rmSync(tmp, { recursive: true, force: true });
      }
    }

    entries.push({
      z: 4,
      west: cell.west,
      south: cell.south,
      east: cell.east,
      north: cell.north,
      year: cell.year,
      scale: HTMC_250K_SCALE,
      sheet: `HTMC 1:250K Overview (${String(cell.west)},${String(cell.south)})`,
      mime: 1,
      filePath: outJpg,
    });
  }
  return entries;
}

/**
 * Re-encodes tile JPEGs in-place at `quality` when projected ISO size nears
 * the CD budget.
 * @param {readonly TopoTileFileEntry[]} entries
 * @param {number} maxBytes
 * @param {number} startQuality
 */
async function enforceJpegBudget(entries, maxBytes, startQuality) {
  const sumBytes = () => {
    let total = 0;
    for (const e of entries) total += statSync(e.filePath).size;
    return total;
  };
  const headroom = 10_000_000;
  let total = sumBytes();
  if (total + headroom <= maxBytes) return;

  const candidates = [Math.max(40, startQuality - 12), 40];
  let lastQuality = startQuality;
  for (const q of candidates) {
    if (q >= lastQuality) continue;
    lastQuality = q;
    console.log(
      `[htmc] ${String(total)} B exceeds CD budget target; re-encoding JPEGs at quality=${String(q)}`,
    );
    for (const e of entries) {
      const part = `${e.filePath}.reenc.jpg`;
      rmSync(part, { force: true });
      try {
        await execFileAsync("gdal_translate", [
          "-q",
          "-of",
          "JPEG",
          "-co",
          `QUALITY=${String(q)}`,
          e.filePath,
          part,
        ]);
        renameSync(part, e.filePath);
      } finally {
        rmSync(part, { force: true });
      }
    }
    total = sumBytes();
    if (total + headroom <= maxBytes) break;
  }
}

if (import.meta.main) {
  const args = parseCliArgs(process.argv.slice(2));
  const ownWork = !args.workDir;
  const workDir = resolve(args.workDir ?? mkdtempSync(join(tmpdir(), "pc-htmc-")));
  mkdirSync(workDir, { recursive: true });

  try {
    const zipPath = join(workDir, "historicaltopo.zip");
    if (!existsSync(zipPath)) {
      console.log(`[htmc] fetching ${HTMC_METADATA_ZIP_URL}`);
      await downloadWithRetry(HTMC_METADATA_ZIP_URL, zipPath);
    }

    const { stdout: csvText } = await execFileAsync(
      "unzip",
      ["-p", zipPath, "historicaltopo.csv"],
      {
        maxBuffer: 256 * 1024 * 1024,
      },
    );
    const parsed = parseHtmcCsv(csvText);
    const filtered = filterHtmcSeries(parsed, {
      scale: HTMC_250K_SCALE,
      ...(args.states.length > 0 ? { states: args.states } : {}),
    }).filter((s) => s.downloadUrl !== "");

    let sheets = dedupeHtmcByQuadYear(filtered);
    if (args.maxSheets !== undefined && sheets.length > args.maxSheets) {
      sheets = sheets.slice(0, args.maxSheets);
    }
    console.log(
      `[htmc] ${String(filtered.length)} raw 1:250,000 sheets -> ${String(sheets.length)} unique (quad, year) sheets`,
    );
    if (sheets.length === 0) {
      throw new Error("no matching HTMC 1:250,000 sheets found");
    }

    /** @type {(TopoTileFileEntry | null)[]} */
    const results = Array.from({ length: sheets.length }, () => null);
    /** @type {HtmcSheet[]} */
    const builtSheets = [];
    /** @type {{ scanId: string, error: string }[]} */
    const failures = [];
    let nextIdx = 0;
    let doneCount = 0;

    const worker = async () => {
      for (;;) {
        const idx = nextIdx;
        nextIdx += 1;
        const sheet = sheets[idx];
        if (!sheet) break;
        try {
          const tile = await buildSheetTile(sheet, workDir, args.pxPerDeg, args.quality);
          results[idx] = tile;
          builtSheets.push(sheet);
        } catch (err) {
          failures.push({
            scanId: sheet.scanId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        doneCount += 1;
        if (doneCount % 200 === 0 || doneCount === sheets.length) {
          console.log(
            `[htmc] processed ${String(doneCount)}/${String(sheets.length)} (failures=${String(failures.length)})`,
          );
        }
      }
    };

    const poolSize = Math.min(args.jobs, sheets.length);
    await Promise.all(Array.from({ length: poolSize }, () => worker()));

    const maxAllowedFailures = Math.max(5, Math.ceil(sheets.length * 0.02));
    if (failures.length > maxAllowedFailures) {
      const sample = failures
        .slice(0, 5)
        .map((f) => `${f.scanId}: ${f.error}`)
        .join("; ");
      throw new Error(
        `[htmc] too many tile failures (${String(failures.length)}/${String(sheets.length)} > ${String(maxAllowedFailures)}): ${sample}`,
      );
    }

    /** @type {TopoTileFileEntry[]} */
    const entries = [];
    for (const r of results) {
      if (r) entries.push(r);
    }

    let overviewCount = 0;
    if (args.overviews) {
      const ovs = await buildOverviewTiles(builtSheets, workDir, args.quality);
      overviewCount = ovs.length;
      for (const ov of ovs) entries.push(ov);
    }

    await enforceJpegBudget(entries, args.maxBytes, args.quality);
    const report = writeTopoDiscFromFiles({
      entries,
      scale: HTMC_250K_SCALE,
      out: args.out,
      maxBytes: args.maxBytes,
    });
    console.log(
      JSON.stringify({
        ...report,
        sheets: builtSheets.length,
        overviews: overviewCount,
        failures: failures.length,
      }),
    );
  } finally {
    if (ownWork) {
      rmSync(workDir, { recursive: true, force: true });
    }
  }
}
