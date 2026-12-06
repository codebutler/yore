// The manifest mode of .github/workflows/publish-staged-disc.yml: a package
// built outside CI that is more than one ISO (a piece image, a seed bundle, a
// hints list…) is staged on a `disc-<pkg>` prerelease with a manifest,
// `<pkg>.publish.json`, naming every file:
//
//   {
//     "version": "1",                    // provided pointer only (see below)
//     "pointer": "provided" | "standard",
//     "pointerAsset": "latest.json",     // provided pointer only
//     "files": [
//       { "name": "root.pieces",         // the release asset's name
//         "key": "root.pieces",          // R2 key under <pkg>/<version>/
//         "bytes": 1945675598, "sha256": "…",
//         "contentType": "application/octet-stream",
//         "image": true }                // standard pointer: the image it names
//     ]
//   }
//
// "provided": the package ships its own pointer (relative URLs, extra fields
// its resolver reads); it is uploaded byte for byte to <pkg>/latest.json and
// its `version` must equal the manifest's. "standard": the workflow takes the
// next channel version (the live pointer's + 1) and writes
// `{ version, image: { url, bytes, sha256 } }` for the file marked `image`.
//
// The workflow runs this with Node 22 (no checkout of node_modules needed):
//   node scripts/publish-staged.mjs assets  <pkg> <release.json>
//   node scripts/publish-staged.mjs ids     <pkg> <dir> <release.json>
//   node scripts/publish-staged.mjs verify  <pkg> <dir>
//   node scripts/publish-staged.mjs version <pkg> <dir> <live latest.json or "">
//   node scripts/publish-staged.mjs uploads <pkg> <dir> <version>
//   node scripts/publish-staged.mjs pointer <pkg> <dir> <version> <base url>
// Each validates the manifest first; the release, the manifest and the
// pointer are untrusted input, so names, keys, versions and content types are
// checked against narrow patterns before any of them reaches a shell.

import { createHash } from "node:crypto";
import { closeSync, openSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CONTENT_TYPE = /^[a-z]+\/[a-z0-9][a-z0-9.+-]{0,99}$/;
const SHA256 = /^[a-f0-9]{64}$/;
/** GitHub refuses a release asset of 2 GiB or more. */
export const MAX_ASSET_BYTES = 2 ** 31 - 1;

/**
 * @typedef {{ name: string, key: string, bytes: number, sha256: string,
 *   contentType: string, image: boolean }} StagedFile
 * @typedef {{ pointer: "provided" | "standard", version: string | null,
 *   pointerAsset: string | null, files: StagedFile[] }} StagedManifest
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {string} path
 * @returns {unknown}
 */
function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

/**
 * The release's assets, `{ name, id }` each.
 * @param {string} path
 */
function releaseAssets(path) {
  const release = readJson(path);
  const assets = isRecord(release) && Array.isArray(release.assets) ? release.assets : [];
  /** @type {{ name: string, id: number }[]} */
  const out = [];
  for (const a of /** @type {unknown[]} */ (assets))
    if (isRecord(a) && typeof a.name === "string" && Number.isSafeInteger(a.id))
      out.push({ name: a.name, id: /** @type {number} */ (a.id) });
  return out;
}

/** @param {string} key */
function checkKey(key) {
  const segments = key.split("/");
  if (!segments.every((s) => SEGMENT.test(s) && !/^\.+$/.test(s)))
    throw new Error(`bad key: ${JSON.stringify(key)}`);
}

/**
 * Validates a parsed `<pkg>.publish.json`.
 * @param {unknown} raw
 * @param {string} pkg
 * @returns {StagedManifest}
 */
export function parseManifest(raw, pkg) {
  if (!VERSION.test(pkg)) throw new Error(`bad package id: ${pkg}`);
  if (!isRecord(raw)) throw new Error("manifest is not an object");
  const { pointer, version, pointerAsset, files } = raw;
  if (pointer !== "provided" && pointer !== "standard")
    throw new Error(`manifest pointer must be "provided" or "standard"`);
  if (!Array.isArray(files) || files.length === 0) throw new Error("manifest lists no files");
  // latest.json is where a standard pointer is written in the staging dir.
  const names = new Set([`${pkg}.publish.json`, "latest.json"]);
  const keys = new Set();
  /** @type {StagedFile[]} */
  const parsed = files.map((file, i) => {
    if (!isRecord(file)) throw new Error(`file ${String(i)} is not an object`);
    const { name, key, bytes, sha256, contentType, image } = file;
    if (typeof name !== "string" || !NAME.test(name))
      throw new Error(`file ${String(i)}: bad name ${JSON.stringify(name)}`);
    if (typeof key !== "string") throw new Error(`${name}: key missing`);
    checkKey(key);
    if (key === "latest.json") throw new Error(`${name}: latest.json is the pointer's key`);
    if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes <= 0)
      throw new Error(`${name}: bad bytes`);
    if (bytes > MAX_ASSET_BYTES) throw new Error(`${name}: over GitHub's 2 GiB asset limit`);
    if (typeof sha256 !== "string" || !SHA256.test(sha256)) throw new Error(`${name}: bad sha256`);
    if (typeof contentType !== "string" || !CONTENT_TYPE.test(contentType))
      throw new Error(`${name}: bad contentType ${JSON.stringify(contentType)}`);
    if (image !== undefined && typeof image !== "boolean") throw new Error(`${name}: bad image`);
    if (names.has(name)) throw new Error(`${name}: listed twice`);
    if (keys.has(key)) throw new Error(`${key}: two files share this key`);
    names.add(name);
    keys.add(key);
    return { name, key, bytes, sha256, contentType, image: image === true };
  });
  const images = parsed.filter((f) => f.image);
  if (pointer === "provided") {
    if (typeof version !== "string" || !VERSION.test(version))
      throw new Error("a provided pointer needs the manifest's version");
    if (typeof pointerAsset !== "string" || !NAME.test(pointerAsset))
      throw new Error("a provided pointer needs pointerAsset");
    if (pointerAsset === `${pkg}.publish.json` || parsed.some((f) => f.name === pointerAsset))
      throw new Error(`${pointerAsset}: is also a file`);
    if (images.length > 1) throw new Error("more than one file is marked image");
    return { pointer, version, pointerAsset, files: parsed };
  }
  if (version !== undefined || pointerAsset !== undefined)
    throw new Error("a standard pointer takes the next channel version; drop version/pointerAsset");
  if (images.length !== 1)
    throw new Error("a standard pointer needs exactly one file marked image");
  return { pointer, version: null, pointerAsset: null, files: parsed };
}

/** @param {string} dir @param {string} pkg */
function readManifest(dir, pkg) {
  return parseManifest(readJson(join(dir, `${pkg}.publish.json`)), pkg);
}

/** @param {string} path */
function sha256File(path) {
  const hash = createHash("sha256");
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(1 << 24);
    for (let n; (n = readSync(fd, buf)) > 0; ) hash.update(buf.subarray(0, n));
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

/**
 * The asset names the manifest needs besides itself, in download order.
 * @param {StagedManifest} manifest
 */
export function assetNames(manifest) {
  const names = manifest.files.map((f) => f.name);
  if (manifest.pointerAsset) names.push(manifest.pointerAsset);
  return names;
}

/**
 * Checks every staged file against the manifest, and a provided pointer's
 * version against the manifest's. Throws on the first difference.
 * @param {StagedManifest} manifest
 * @param {string} dir
 */
export function verifyStaged(manifest, dir) {
  const lines = [];
  for (const f of manifest.files) {
    const path = join(dir, f.name);
    const bytes = statSync(path).size;
    if (bytes !== f.bytes)
      throw new Error(`${f.name}: ${String(bytes)} bytes, manifest says ${String(f.bytes)}`);
    const sha256 = sha256File(path);
    if (sha256 !== f.sha256)
      throw new Error(`${f.name}: sha256 ${sha256}, manifest says ${f.sha256}`);
    lines.push(`verified ${f.name}: ${String(bytes)} bytes, sha256 ${sha256}`);
  }
  if (manifest.pointerAsset) {
    const pointer = readJson(join(dir, manifest.pointerAsset));
    if (!isRecord(pointer)) throw new Error("the provided pointer is not an object");
    if (String(pointer.version) !== manifest.version)
      throw new Error(
        `the provided pointer is version ${String(pointer.version)}, manifest says ${String(manifest.version)}`,
      );
    lines.push(`verified ${manifest.pointerAsset}: version ${manifest.version}`);
  }
  return lines;
}

/**
 * The version to publish. A standard pointer takes the live version + 1; a
 * provided one is the manifest's and must not already be live (versioned
 * objects are cached as immutable for a year, so a republish under the same
 * version would serve stale bytes). A retry after a run that failed before
 * the pointer flipped is allowed: the live pointer is still the old one.
 * Numeric versions must also be newer than the live one.
 * @param {StagedManifest} manifest
 * @param {unknown} live the live pointer, or null when none is published
 */
export function publishVersion(manifest, live) {
  const raw = isRecord(live) ? live.version : undefined;
  const current = typeof raw === "string" || typeof raw === "number" ? raw : undefined;
  if (manifest.pointer === "standard") {
    const n = current === undefined ? 0 : Number(current);
    if (!Number.isSafeInteger(n) || n < 0)
      throw new Error(`live version ${String(current)} is not a channel number`);
    return String(n + 1);
  }
  const version = /** @type {string} */ (manifest.version);
  if (current !== undefined && String(current) === version)
    throw new Error(`version ${version} is already live; bump the manifest's version`);
  // Channel numbers only move forward: an older number would overwrite that
  // version's immutable objects and roll the pointer back. (A content-hash
  // version has no order; it only must not be the live one.)
  const integer = /^\d+$/;
  if (current !== undefined && integer.test(String(current)) && integer.test(version))
    if (Number(version) <= Number(current))
      throw new Error(`version ${version} is older than the live ${String(current)}`);
  return version;
}

/**
 * `local<TAB>remote key<TAB>content type` per file, the pointer last.
 * @param {StagedManifest} manifest
 * @param {string} pkg
 * @param {string} version
 */
export function uploadPlan(manifest, pkg, version) {
  if (!VERSION.test(version)) throw new Error(`bad version: ${version}`);
  const rows = manifest.files.map((f) => [f.name, `${pkg}/${version}/${f.key}`, f.contentType]);
  rows.push([manifest.pointerAsset ?? "latest.json", `${pkg}/latest.json`, "application/json"]);
  return rows;
}

/**
 * The standard pointer for a manifest whose image is one of its files.
 * @param {StagedManifest} manifest
 * @param {string} pkg
 * @param {string} version
 * @param {string} base the public packages URL, e.g. https://host/packages
 */
export function standardPointer(manifest, pkg, version, base) {
  const image = manifest.files.find((f) => f.image);
  if (!image || manifest.pointer !== "standard") throw new Error("not a standard pointer");
  const n = Number(version);
  return {
    version: n,
    image: {
      url: `${base}/${pkg}/${version}/${image.key}`,
      bytes: image.bytes,
      sha256: image.sha256,
    },
  };
}

function main() {
  const [command, pkg, ...rest] = process.argv.slice(2);
  if (!pkg || !VERSION.test(pkg)) throw new Error(`bad package id: ${String(pkg)}`);
  if (command === "assets") {
    // From the release JSON: is this a manifest release, and which asset ids?
    const assets = releaseAssets(rest[0]);
    const manifestAsset = assets.find((a) => a.name === `${pkg}.publish.json`);
    if (!manifestAsset) {
      console.log("mode=iso");
      return;
    }
    console.log("mode=manifest");
    console.log(`manifest=${String(manifestAsset.id)}`);
  } else if (command === "ids") {
    // After the manifest is downloaded: `name<TAB>id` for each asset it needs.
    const [dir, releasePath] = rest;
    const manifest = readManifest(dir, pkg);
    const assets = releaseAssets(releasePath);
    for (const name of assetNames(manifest)) {
      const asset = assets.find((a) => a.name === name);
      if (!asset) throw new Error(`no release asset ${name}`);
      console.log(`${name}\t${String(asset.id)}`);
    }
  } else if (command === "verify") {
    for (const line of verifyStaged(readManifest(rest[0], pkg), rest[0])) console.log(line);
  } else if (command === "version") {
    const [dir, livePath] = rest;
    const live = livePath ? readJson(livePath) : null;
    console.log(publishVersion(readManifest(dir, pkg), live));
  } else if (command === "uploads") {
    const [dir, version] = rest;
    for (const row of uploadPlan(readManifest(dir, pkg), pkg, version)) console.log(row.join("\t"));
  } else if (command === "pointer") {
    const [dir, version, base] = rest;
    const manifest = readManifest(dir, pkg);
    if (manifest.pointer !== "standard") return;
    const pointer = standardPointer(manifest, pkg, version, base);
    writeFileSync(join(dir, "latest.json"), JSON.stringify(pointer, null, 2) + "\n");
  } else {
    throw new Error(`unknown command: ${String(command)}`);
  }
}

if (process.argv[1]?.endsWith("publish-staged.mjs")) main();
