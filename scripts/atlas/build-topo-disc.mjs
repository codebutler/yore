#!/usr/bin/env bun
// Builds a USGS Historical Topographic Map Collection (`ATT1`) overlay ISO
// from a `--tiles-manifest <json>` list of pre-tiled raster images. Pure
// `assembleTopoDisc` builder is exported for unit tests.

/** @import { TopoMime, TopoTileInput } from "../../apps/atlas/topo/format.ts" */

import { createHash } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { deflateRawSync, gzipSync } from "node:zlib";
import { ByteWriter } from "../../apps/atlas/tiger/codec.ts";
import { writeU64 } from "../../apps/atlas/tiger/streets.ts";
import {
  encodeTopoTiles,
  TOPO_FILE,
  TOPO_HEADER_BYTES,
  TOPO_MAGIC,
} from "../../apps/atlas/topo/format.ts";
import { buildIso, buildIsoFromDir } from "../lib/iso-builder.ts";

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

/** @param {string} a @param {string} b */
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** @param {number} deg */
const toE5 = (deg) => Math.round(deg * 1e5);

/**
 * Computes SHA-256 of a file on disk without buffering the whole image in RAM.
 * @param {string} filePath
 * @returns {string}
 */
function sha256File(filePath) {
  const hash = createHash("sha256");
  const buf = Buffer.allocUnsafe(4 * 1024 * 1024);
  const fd = openSync(filePath, "r");
  try {
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      hash.update(buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

/**
 * @typedef {{
 *   readonly z: number;
 *   readonly west: number;
 *   readonly south: number;
 *   readonly east: number;
 *   readonly north: number;
 *   readonly year: number;
 *   readonly scale: number;
 *   readonly sheet: string;
 *   readonly mime: TopoMime;
 *   readonly filePath: string;
 * }} TopoTileFileEntry
 */

/**
 * Streams tile image files into a disk-backed `ATT1` archive and packs the
 * deterministic ISO via `xorriso` (`buildIsoFromDir`) without holding all tiles
 * or the finished ISO image in Node/Bun memory.
 * @param {{ entries: readonly TopoTileFileEntry[], scale?: number, out: string, maxBytes?: number }} opts
 */
export function writeTopoDiscFromFiles(opts) {
  const { entries, scale = 250_000, out, maxBytes } = opts;
  const ordered = [...entries].sort(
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

  /** @type {string[]} */
  const sheets = [];
  /** @type {Map<string, number>} */
  const sheetIds = new Map();
  let minYear = Infinity;
  let maxYear = -Infinity;
  for (const t of ordered) {
    if (!sheetIds.has(t.sheet)) {
      sheetIds.set(t.sheet, sheets.length);
      sheets.push(t.sheet);
    }
    if (t.year > 0) {
      if (t.year < minYear) minYear = t.year;
      if (t.year > maxYear) maxYear = t.year;
    }
  }
  /** @type {[number, number] | null} */
  const years = Number.isFinite(minYear) && Number.isFinite(maxYear) ? [minYear, maxYear] : null;

  const utf8 = new TextEncoder();
  const w = new ByteWriter().uvarint(sheets.length);
  for (const s of sheets) {
    const b = utf8.encode(s);
    w.uvarint(b.length).bytes(b);
  }
  w.uvarint(ordered.length);

  const stageDir = mkdtempSync(join(tmpdir(), "pc-topo-stage-"));
  const outAbs = resolve(out);
  mkdirSync(dirname(outAbs), { recursive: true });
  const partPath = `${outAbs}.part`;
  rmSync(partPath, { force: true });

  try {
    const binPath = join(stageDir, TOPO_FILE);
    mkdirSync(dirname(binPath), { recursive: true });
    let payloadLen = 0;
    let dirLen = 0;

    const fd = openSync(binPath, "w");
    try {
      writeSync(fd, Buffer.alloc(TOPO_HEADER_BYTES));
      for (const t of ordered) {
        if (!Number.isInteger(t.z) || t.z < 0 || t.z > 255) {
          throw new RangeError(`topo: zoom level ${String(t.z)} out of 0..255`);
        }
        const tileBytes = readFileSync(t.filePath);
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
          .uvarint(tileBytes.length);
        writeSync(fd, tileBytes);
        payloadLen += tileBytes.length;
      }

      const dir = deflate(w.finish());
      dirLen = dir.length;
      writeSync(fd, dir);

      const dirOffset = TOPO_HEADER_BYTES + payloadLen;
      const hdr = new Uint8Array(TOPO_HEADER_BYTES);
      for (let i = 0; i < 4; i += 1) hdr[i] = TOPO_MAGIC.charCodeAt(i);
      const dv = new DataView(hdr.buffer);
      dv.setUint32(4, 1, true);
      dv.setUint32(8, ordered.length, true);
      writeU64(dv, 12, dirOffset);
      dv.setUint32(20, dirLen, true);
      writeSync(fd, hdr, 0, hdr.length, 0);
    } finally {
      closeSync(fd);
    }

    const tileBytes = TOPO_HEADER_BYTES + payloadLen + dirLen;
    const meta = {
      format: "topo",
      topo: {
        file: TOPO_FILE,
        tiles: ordered.length,
        scale,
        years,
      },
    };
    writeFileSync(join(stageDir, "meta.json"), gzip(utf8.encode(JSON.stringify(meta))));

    buildIsoFromDir({
      volumeLabel: VOLUME_LABEL,
      dir: stageDir,
      out: partPath,
      joliet: true,
      rockRidge: true,
    });

    const bytes = statSync(partPath).size;
    if (maxBytes !== undefined && bytes > maxBytes) {
      throw new Error(
        `atlas-topo ISO size ${String(bytes)} exceeds budget ${String(maxBytes)} bytes`,
      );
    }
    renameSync(partPath, outAbs);

    const report = {
      volumeLabel: VOLUME_LABEL,
      bytes,
      sha256: sha256File(outAbs),
      tiles: ordered.length,
      scale,
      years,
      tileBytes,
    };
    writeFileSync(`${outAbs}.json`, JSON.stringify(report, null, 2) + "\n");
    return report;
  } finally {
    rmSync(partPath, { force: true });
    rmSync(stageDir, { recursive: true, force: true });
  }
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
  /** @type {{ tilesManifest?: string, out?: string, scale: number, maxBytes?: number }} */
  const o = { scale: 250_000 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--tiles-manifest") o.tilesManifest = argv[++i];
    else if (a === "--out") o.out = argv[++i];
    else if (a === "--scale") {
      const n = Number(argv[++i]);
      if (!Number.isFinite(n) || n <= 0) throw new Error("--scale must be a positive number");
      o.scale = n;
    } else if (a === "--max-bytes") {
      const n = Number(argv[++i]);
      if (!Number.isFinite(n) || n <= 0) throw new Error("--max-bytes must be a positive number");
      o.maxBytes = n;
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
    maxBytes: o.maxBytes,
  };
}

/**
 * Reads a JSON tiles manifest file into `TopoTileFileEntry[]`.
 * @param {string} manifestPath
 * @param {number} defaultScale
 * @returns {TopoTileFileEntry[]}
 */
function loadManifestEntries(manifestPath, defaultScale) {
  const absManifest = resolve(manifestPath);
  const baseDir = dirname(absManifest);
  const parsed = /** @type {unknown} */ (JSON.parse(readFileSync(absManifest, "utf8")));
  if (!Array.isArray(parsed)) {
    throw new Error("tiles-manifest must be a JSON array");
  }
  const items = /** @type {readonly unknown[]} */ (parsed);
  /** @type {TopoTileFileEntry[]} */
  const entries = [];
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
    const filePath = resolve(baseDir, relFile);
    const scaleVal = obj.scale === undefined ? defaultScale : reqNum(obj, "scale", i);
    entries.push({
      z: reqNum(obj, "z", i),
      west: reqNum(obj, "west", i),
      south: reqNum(obj, "south", i),
      east: reqNum(obj, "east", i),
      north: reqNum(obj, "north", i),
      year: reqNum(obj, "year", i),
      scale: scaleVal,
      sheet,
      mime: inferMime(obj.mime, filePath, i),
      filePath,
    });
  }
  return entries;
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));
  const entries = loadManifestEntries(args.tilesManifest, args.scale);
  const report = writeTopoDiscFromFiles({
    entries,
    scale: args.scale,
    out: args.out,
    maxBytes: args.maxBytes,
  });
  console.log(`${String(report.bytes)} bytes, sha256 ${report.sha256}`);
}
