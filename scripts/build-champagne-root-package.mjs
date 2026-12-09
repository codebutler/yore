#!/usr/bin/env node
// Build the champagne-root package (Mac OS X 10.6.7 for apps/champagne) from
// a packed root image, ready to upload to the pc-packages bucket.
//
//   node scripts/build-champagne-root-package.mjs --fork ~/src/Champagne \
//     --image root.img --overlay warm-overlay/ --hints hints.json --version 1 --out OUT
//
//   --fork     a checkout of https://github.com/codebutler/Champagne (its
//              tools/browser/pack-image.mjs and bundle.mjs do the packing)
//   --image    the system packed with `champagne --pack-root DIR IMAGE`
//   --overlay  a warm overlay (`tools/make-warm-overlay.sh`): the font and
//              LaunchServices caches a first launch would spend a minute on
//   --hints    a JSON list of the pieces the bundled programs read (the
//              union of the launcher's `root.touched` from one launch each)
//   --version  the channel version
//
// Writes OUT/<version>/root.pieces, seed.json, hints.json and OUT/latest.json
// (URLs relative to it). Upload the versioned files first and latest.json
// last; see .claude/rules/disc-packages.md ("champagne-root").
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** @type {Record<string, string>} */
const options = {};
const argv = process.argv.slice(2);
for (let i = 0; i + 1 < argv.length; i += 2) options[argv[i].replace(/^--/, "")] = argv[i + 1];
for (const name of ["fork", "image", "overlay", "hints", "version", "out"]) {
  if (!options[name]) {
    console.error(`missing --${name}; see the header of ${path.basename(process.argv[1])}`);
    process.exit(2);
  }
}
const version = String(options.version);
if (!/^[\w.-]+$/.test(version)) throw new Error("bad --version");

const dir = path.join(String(options.out), version);
fs.mkdirSync(dir, { recursive: true });
const tools = path.join(options.fork, "tools", "browser");
const pieces = path.join(dir, "root.pieces");
execFileSync("node", [path.join(tools, "pack-image.mjs"), options.image, pieces], {
  stdio: "inherit",
});
execFileSync(
  "node",
  [path.join(tools, "bundle.mjs"), options.overlay, path.join(dir, "seed.json")],
  {
    stdio: "inherit",
  },
);
/** @type {unknown} */
const hints = JSON.parse(fs.readFileSync(String(options.hints), "utf8"));
if (!Array.isArray(hints) || !hints.every(Number.isInteger))
  throw new Error("--hints is not a list of pieces");
fs.writeFileSync(
  path.join(dir, "hints.json"),
  JSON.stringify([...new Set(hints)].sort((a, b) => a - b)),
);

const hash = createHash("sha256");
const fd = fs.openSync(pieces, "r");
const buffer = Buffer.alloc(1 << 24);
for (let n; (n = fs.readSync(fd, buffer)) > 0; ) hash.update(buffer.subarray(0, n));
fs.closeSync(fd);
const latest = {
  version,
  image: {
    url: `${version}/root.pieces`,
    bytes: fs.statSync(pieces).size,
    sha256: hash.digest("hex"),
  },
  seed: `${version}/seed.json`,
  hints: `${version}/hints.json`,
};
fs.writeFileSync(path.join(options.out, "latest.json"), JSON.stringify(latest) + "\n");
console.log(JSON.stringify(latest));
