// scripts/atlas/tiger/fetch-ct-fixture.mjs
// Regenerates test-fixtures/tiger/09007/ — Middlesex County, Connecticut, in
// every TIGER/Line release Atlas reads (1992, 1999, 2000, 2002, 2003, 2005
// Second Edition, 2006 Second Edition) — from the Census Bureau's own
// archives. Each zip's sha256 is checked before anything is written, so a
// changed upstream file fails loudly instead of silently moving the reader
// tests' expected values. The 1999–2005 paths and sha256s are the source
// mirror's manifest entries (fetched from UChicago, sha256-checked against
// Census).
//
//   bun scripts/atlas/tiger/fetch-ct-fixture.mjs [workdir] [--only 1999,2002]
//                                                [--mirror <tiger-sources root>]
//
// --only regenerates just those directories. --mirror reads each zip from a
// local source mirror (<root>/<dir>/<path>) instead of Census; the sha256
// check is the same.
//
// Needs `curl` and `unzip`. Output is gzip -9 (no timestamp), so a rerun over
// unchanged sources rewrites byte-identical files.

// @ts-nocheck — build-time script.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const BASE = "https://www2.census.gov/geo/tiger";
const OUT = join(dirname(fileURLToPath(import.meta.url)), "../../../test-fixtures/tiger/09007");

const SOURCES = [
  {
    url: `${BASE}/TIGER1992/09/09007.zip`,
    sha256: "97b37800368cc9989254b05d63fa58d82d55b9f9a4e08178710cb1b7f82e8801",
    dir: "1992",
    members: ["1", "2", "4", "5", "6", "7"].map((t) => `TGR09007.F5${t}`),
  },
  {
    url: `${BASE}/TIGER1992/09/OtherFiles.zip`,
    sha256: "c7ee81a81221c091331f916434984c42f9433d125abf249950116c533fd259b7",
    dir: "1992",
    members: ["TGR92S09.NAM"],
  },
  {
    url: `${BASE}/tiger2k/ct/tgr09007.zip`,
    sha256: "70a7222c745cdcd7be6b44be2a25bfbd8571a3fd99796eebe9e8c0b3e67ad5c0",
    dir: "2000",
    members: ["1", "2", "4", "5", "6", "7", "C"].map((t) => `TGR09007.RT${t}`),
  },
  {
    url: `${BASE}/tiger2006se/CT/TGR09007.ZIP`,
    sha256: "899f179c3dd8f8f210395a62ee1f7171f18b740309c31190be3bafa79ad3e606",
    dir: "2006",
    members: ["1", "2", "4", "5", "6", "7", "C"].map((t) => `TGR09007.RT${t}`),
  },
  {
    url: `${BASE}/TIGER1999/CT/tgr09007.zip`,
    sha256: "2563f1f9b529391f6246a22e27fe9e80e47b2772cd9a113d4bcbb3aa107c008c",
    dir: "1999",
    members: ["1", "2", "4", "5", "6", "7", "C"].map((t) => `TGR09007.RT${t}`),
  },
  {
    url: `${BASE}/TIGER2002/09_ct/tgr09007.zip`,
    sha256: "db9df0203e2162eca2c0ccdba983256ac87ec73cb4cf6ade2825d12fe9f8a7d5",
    dir: "2002",
    members: ["1", "2", "4", "5", "6", "7", "C"].map((t) => `TGR09007.RT${t}`),
  },
  {
    url: `${BASE}/TIGER2003/09_CT/tgr09007.zip`,
    sha256: "d9a69ff379076c39f473dc6593d1f0ca9f4e29ffab7019266593db0163128bfa",
    dir: "2003",
    members: ["1", "2", "4", "5", "6", "7", "C"].map((t) => `TGR09007.RT${t}`),
  },
  {
    url: `${BASE}/tiger2005se/09_CT/tgr09007.zip`,
    sha256: "42962cc80f1cc58bd15d5ba3063d1001fdc3de145d72e9772458a3e1158fc669",
    dir: "2005",
    members: ["1", "2", "4", "5", "6", "7", "C"].map((t) => `TGR09007.RT${t}`),
  },
];

const args = process.argv.slice(2);
/** @param {string} name @returns {string | null} */
function option(name) {
  const i = args.indexOf(name);
  if (i < 0) return null;
  const value = args[i + 1];
  if (!value) throw new Error(`${name} needs a value`);
  args.splice(i, 2);
  return value;
}
const only = option("--only")?.split(",") ?? null;
const mirror = option("--mirror");

const work = args[0] || mkdtempSync(join(tmpdir(), "tiger-ct-"));
mkdirSync(work, { recursive: true });

let total = 0;
for (const [i, src] of SOURCES.entries()) {
  if (only && !only.includes(src.dir)) continue;
  let zip = join(work, `src${String(i)}.zip`);
  if (mirror) zip = join(mirror, src.dir, src.url.slice(BASE.length + 1));
  else execFileSync("curl", ["-fsS", "-o", zip, src.url], { stdio: "inherit" });
  const digest = createHash("sha256").update(readFileSync(zip)).digest("hex");
  if (digest !== src.sha256) {
    throw new Error(`${src.url}: sha256 ${digest}, expected ${src.sha256}`);
  }
  const dir = join(OUT, src.dir);
  mkdirSync(dir, { recursive: true });
  for (const member of src.members) {
    // Archive member names differ in case between editions; -C matches either.
    const bytes = execFileSync("unzip", ["-p", "-C", zip, member], {
      maxBuffer: 64 << 20,
    });
    if (bytes.length === 0) throw new Error(`${src.url}: ${member} missing or empty`);
    const gz = gzipSync(bytes, { level: 9 });
    writeFileSync(join(dir, `${member}.gz`), gz);
    total += gz.length;
    console.log(`${src.dir}/${member}.gz ${String(bytes.length)} → ${String(gz.length)} bytes`);
  }
}
console.log(`wrote ${(total / 1048576).toFixed(2)} MB to ${OUT}`);
