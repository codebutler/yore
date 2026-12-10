#!/usr/bin/env bun
// Builds a tile-level `street-delta` ISO from an adjacent standalone `street`
// base ISO and target ISO (`--base`, `--target`, `--base-id`, `--out`).
// Only changed/added tile blocks (`ATD1`) and changed metadata/shards are
// stored in the output disc; unchanged tiles and identical shards stay referenced
// on `--base-id`. Pure builder exported for tests.

/** @import { IsoNode } from "../../sdk/system/files/internal/iso9660.ts" */
/** @import { JsonValue } from "../../sdk/std/json-value.ts" */

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { deflateRawSync, gunzipSync, gzipSync } from "node:zlib";
import { tigerMeta } from "../../apps/atlas/editions.ts";
import {
  STREETS_DELTA_FILE,
  applyStreetsDelta,
  buildStreetsDelta,
} from "../../apps/atlas/tiger/streets-delta.ts";
import { parseIso } from "../../sdk/system/files/internal/iso9660.ts";
import { VOLUME_LABEL } from "../build-atlas-data-iso.mjs";
import { buildIso } from "../lib/iso-builder.ts";

/** @param {Uint8Array} b */
const deflate = (b) => new Uint8Array(deflateRawSync(b, { level: 9 }));
/** @param {Uint8Array} b */
const gzip = (b) => new Uint8Array(gzipSync(b, { level: 9 }));
/** @param {Uint8Array} b */
const sha256 = (b) => createHash("sha256").update(b).digest("hex");

/**
 * @param {Uint8Array} a
 * @param {Uint8Array} b
 */
function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** @param {Uint8Array} bytes */
async function readIsoFiles(bytes) {
  const { root } = await parseIso(bytes);
  /** @type {Map<string, Uint8Array>} */
  const out = new Map();
  /**
   * @param {IsoNode} node
   * @param {string} prefix
   */
  const walk = (node, prefix) => {
    for (const child of node.children ?? []) {
      const path = `${prefix}/${child.name}`;
      if (child.isDir) walk(child, path);
      else out.set(path, bytes.subarray(child.lba * 2048, child.lba * 2048 + child.size));
    }
  };
  walk(root, "");
  return out;
}

/**
 * @param {Map<string, Uint8Array>} files
 * @param {string} what
 */
function readMetaJson(files, what) {
  const raw = files.get("/meta.json");
  if (!raw) throw new Error(`${what}: /meta.json missing`);
  const text = new TextDecoder().decode(gunzipSync(raw));
  return /** @type {Record<string, JsonValue>} */ (JSON.parse(text));
}

/**
 * Builds a deterministic `street-delta` ISO + JSON report comparing `targetIso` against `baseIso`.
 * @param {{ baseIso: Uint8Array, targetIso: Uint8Array, baseId: string, baseSha256?: string, verify?: boolean }} opts
 */
export async function buildDeltaDiscBytes(opts) {
  const { baseIso, targetIso, baseId, baseSha256, verify = false } = opts;
  if (!baseId) throw new Error("delta: baseId is required");

  const [baseFiles, targetFiles] = await Promise.all([
    readIsoFiles(baseIso),
    readIsoFiles(targetIso),
  ]);
  const baseMeta = readMetaJson(baseFiles, `base ${baseId}`);
  const baseTiger = tigerMeta(baseMeta);
  if (!baseTiger || baseTiger.format !== "street") {
    throw new Error(`delta: base ${baseId} must be a standalone street disc`);
  }

  const targetMeta = readMetaJson(targetFiles, "target disc");
  const targetTiger = tigerMeta(targetMeta);
  if (!targetTiger || targetTiger.format !== "street") {
    throw new Error("delta: target disc must be a standalone street disc");
  }

  const baseStreets = baseFiles.get(targetTiger.streets);
  const targetStreets = targetFiles.get(targetTiger.streets);
  if (!baseStreets) throw new Error(`delta: base ${baseId} missing ${targetTiger.streets}`);
  if (!targetStreets) throw new Error(`delta: target missing ${targetTiger.streets}`);

  const { delta, stats } = await buildStreetsDelta(baseStreets, targetStreets, deflate);
  if (verify) {
    const rebuilt = await applyStreetsDelta(baseStreets, delta, deflate);
    if (!bytesEqual(rebuilt, targetStreets)) {
      throw new Error(
        `delta: applyStreetsDelta mismatch (${sha256(rebuilt)} vs ${sha256(targetStreets)})`,
      );
    }
  }

  /** @type {Record<string, Uint8Array>} */
  const files = {};
  /** @type {string[]} */
  const unchanged = [];

  for (const path of [...targetFiles.keys()].sort()) {
    if (path === "/meta.json" || path === targetTiger.streets) continue;
    const tBytes = targetFiles.get(path);
    if (!tBytes) continue;
    const bBytes = baseFiles.get(path);
    if (bBytes && bytesEqual(tBytes, bBytes)) {
      unchanged.push(path);
    } else {
      files[path] = tBytes;
    }
  }

  const streetsDeltaPath = `/${STREETS_DELTA_FILE}`;
  files[streetsDeltaPath] = delta;

  const deltaMeta = {
    ...targetMeta,
    format: "street-delta",
    delta: {
      base: baseId,
      streetsDelta: streetsDeltaPath,
      unchanged,
      ...(baseSha256 ? { baseSha256 } : {}),
    },
  };
  files["/meta.json"] = gzip(new TextEncoder().encode(JSON.stringify(deltaMeta)));

  const iso = buildIso({
    volumeLabel: `${VOLUME_LABEL} ${String(targetTiger.year)}`,
    files,
    joliet: true,
    rockRidge: true,
  });

  const report = {
    baseId,
    baseYear: baseTiger.year,
    targetYear: targetTiger.year,
    bytes: iso.length,
    sha256: sha256(iso),
    targetIsoBytes: targetIso.length,
    unchangedFiles: unchanged.length,
    changedFiles: Object.keys(files).length,
    streets: stats,
  };
  return { iso, report };
}

/** @param {string[]} argv */
function parseArgs(argv) {
  /** @type {{ base?: string, target?: string, baseId?: string, out?: string, verify: boolean }} */
  const o = { verify: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base") o.base = argv[++i];
    else if (a === "--target") o.target = argv[++i];
    else if (a === "--base-id") o.baseId = argv[++i];
    else if (a === "--out") o.out = argv[++i];
    else if (a === "--verify") o.verify = true;
    else throw new Error(`unknown argument ${String(a)}`);
  }
  if (!o.base || !o.target || !o.baseId || !o.out) {
    throw new Error("--base, --target, --base-id, and --out are required");
  }
  return {
    base: o.base,
    target: o.target,
    baseId: o.baseId,
    out: o.out,
    verify: o.verify,
  };
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));
  const baseIso = new Uint8Array(readFileSync(args.base));
  const targetIso = new Uint8Array(readFileSync(args.target));
  const baseSha256 = sha256(baseIso);
  const { iso, report } = await buildDeltaDiscBytes({
    baseIso,
    targetIso,
    baseId: args.baseId,
    baseSha256,
    verify: args.verify,
  });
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
  console.log(JSON.stringify(report.streets));
}
