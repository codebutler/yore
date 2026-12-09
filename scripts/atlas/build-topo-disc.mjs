#!/usr/bin/env bun
// Builds a USGS Historical Topographic Map Collection (`ATT1`) overlay ISO
// from a `--tiles-manifest <json>` list of pre-tiled raster images. Pure
// `assembleTopoDisc` builder is exported for unit tests.

/** @import { TopoMime, TopoTileInput } from "../../apps/atlas/topo/format.ts" */

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { deflateRawSync, gzipSync } from "node:zlib";
import { encodeTopoTiles, TOPO_FILE } from "../../apps/atlas/topo/format.ts";
import { buildIso } from "../lib/iso-builder.ts";

export const VOLUME_LABEL = "Atlas Topo";
export { TOPO_FILE };

/** @param {Uint8Array} b */
const deflate = (b) => new Uint8Array(deflateRawSync(b, { level: 9 }));
/** @param {Uint8Array} b */
const gzip = (b) => new Uint8Array(gzipSync(b, { level: 9 }));
/** @param {Uint8Array} b */
const sha256 = (b) => createHash("sha256").update(b).digest("hex");

/**
 * Builds a deterministic `ATT1` topo overlay ISO + build report.
 * @param {{ tiles: readonly TopoTileInput[], scale?: number }} opts
 */
export function assembleTopoDisc(opts) {
  const { tiles, scale = 250_000 } = opts;
  const encoded = encodeTopoTiles(tiles, deflate);

  let minYear = Infinity;
  let maxYear = -Infinity;
  for (const t of tiles) {
    if (t.year > 0) {
      if (t.year < minYear) minYear = t.year;
      if (t.year > maxYear) maxYear = t.year;
    }
  }
  /** @type {[number, number] | null} */
  const years = Number.isFinite(minYear) && Number.isFinite(maxYear) ? [minYear, maxYear] : null;

  const meta = {
    format: "topo",
    topo: {
      file: TOPO_FILE,
      tiles: tiles.length,
      scale,
      years,
    },
  };

  /** @type {Record<string, Uint8Array>} */
  const files = {
    [`/${TOPO_FILE}`]: encoded,
    "/meta.json": gzip(new TextEncoder().encode(JSON.stringify(meta))),
  };

  const iso = buildIso({
    volumeLabel: VOLUME_LABEL,
    files,
    joliet: true,
    rockRidge: true,
  });

  return {
    iso,
    report: {
      volumeLabel: VOLUME_LABEL,
      bytes: iso.length,
      sha256: sha256(iso),
      tiles: tiles.length,
      scale,
      years,
      tileBytes: encoded.length,
    },
  };
}

/**
 * @param {unknown} mimeValue
 * @param {string} filePath
 * @param {number} index
 * @returns {TopoMime}
 */
function inferMime(mimeValue, filePath, index) {
  if (mimeValue === 0 || mimeValue === 1 || mimeValue === 2) return mimeValue;
  if (typeof mimeValue === "string") {
    const m = mimeValue.trim().toLowerCase();
    if (m === "image/png" || m === "png") return 0;
    if (m === "image/jpeg" || m === "image/jpg" || m === "jpeg" || m === "jpg") return 1;
    if (m === "image/webp" || m === "webp") return 2;
    throw new Error(`manifest[${String(index)}]: unsupported mime "${mimeValue}"`);
  }
  const ext = extname(filePath).toLowerCase();
  if (ext === ".png") return 0;
  if (ext === ".jpg" || ext === ".jpeg") return 1;
  if (ext === ".webp") return 2;
  throw new Error(`manifest[${String(index)}]: cannot infer image mime from "${filePath}"`);
}

/**
 * @param {Record<string, unknown>} raw
 * @param {string} key
 * @param {number} index
 * @returns {number}
 */
function reqNum(raw, key, index) {
  const v = raw[key];
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new Error(`manifest[${String(index)}]: expected finite number for "${key}"`);
  }
  return v;
}

/** @param {string[]} argv */
function parseArgs(argv) {
  /** @type {{ tilesManifest?: string, out?: string, scale: number }} */
  const o = { scale: 250_000 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--tiles-manifest") o.tilesManifest = argv[++i];
    else if (a === "--out") o.out = argv[++i];
    else if (a === "--scale") {
      const n = Number(argv[++i]);
      if (!Number.isFinite(n) || n <= 0) throw new Error("--scale must be a positive number");
      o.scale = n;
    } else {
      throw new Error(`unknown argument ${String(a)}`);
    }
  }
  if (!o.tilesManifest || !o.out) {
    throw new Error("--tiles-manifest and --out are required");
  }
  return {
    tilesManifest: o.tilesManifest,
    out: o.out,
    scale: o.scale,
  };
}

/**
 * Reads a JSON tiles manifest file into `TopoTileInput[]`.
 * @param {string} manifestPath
 * @param {number} defaultScale
 * @returns {TopoTileInput[]}
 */
function loadManifestTiles(manifestPath, defaultScale) {
  const absManifest = resolve(manifestPath);
  const baseDir = dirname(absManifest);
  const parsed = /** @type {unknown} */ (JSON.parse(readFileSync(absManifest, "utf8")));
  if (!Array.isArray(parsed)) {
    throw new Error("tiles-manifest must be a JSON array");
  }
  const items = /** @type {readonly unknown[]} */ (parsed);
  /** @type {TopoTileInput[]} */
  const tiles = [];
  for (let i = 0; i < items.length; i += 1) {
    const entry = items[i];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`manifest[${String(i)}]: expected object`);
    }
    const obj = /** @type {Record<string, unknown>} */ (entry);
    const relFile = obj.file;
    if (typeof relFile !== "string" || relFile.trim() === "") {
      throw new Error(`manifest[${String(i)}]: missing "file" path`);
    }
    const sheet = obj.sheet;
    if (typeof sheet !== "string") {
      throw new Error(`manifest[${String(i)}]: missing "sheet" name`);
    }
    const absTile = resolve(baseDir, relFile);
    const bytes = new Uint8Array(readFileSync(absTile));
    const scaleVal = obj.scale === undefined ? defaultScale : reqNum(obj, "scale", i);
    tiles.push({
      z: reqNum(obj, "z", i),
      west: reqNum(obj, "west", i),
      south: reqNum(obj, "south", i),
      east: reqNum(obj, "east", i),
      north: reqNum(obj, "north", i),
      year: reqNum(obj, "year", i),
      scale: scaleVal,
      sheet,
      mime: inferMime(obj.mime, absTile, i),
      bytes,
    });
  }
  return tiles;
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));
  const tiles = loadManifestTiles(args.tilesManifest, args.scale);
  const { iso, report } = assembleTopoDisc({ tiles, scale: args.scale });
  mkdirSync(dirname(args.out), { recursive: true });
  const part = `${args.out}.part`;
  rmSync(part, { force: true });
  try {
    writeFileSync(part, iso);
    renameSync(part, args.out);
  } finally {
    rmSync(part, { force: true });
  }
  writeFileSync(`${args.out}.json`, JSON.stringify(report, null, 2) + "\n");
  console.log(`${String(report.bytes)} bytes, sha256 ${report.sha256}`);
}
