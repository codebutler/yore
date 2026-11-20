// scripts/atlas/history/zip.mjs
// Reading the mirrored sources: a file checked against the mirror's manifest,
// and members of its zips (unzip shell-outs). Shared by fetch.mjs,
// fetch-ct-fixture.mjs and build-history-disc.mjs.
//
// Newberry's Gen001 zip is slightly damaged: unzip reports "12104 extra
// bytes at beginning or within zipfile" and "bad zipfile offset (local
// header sig)" on its first entry, re-compensates, and then reads every
// member with a good CRC, but exits 1 (listing) or 2 (extracting). So a
// member is read whatever unzip's exit below 3, and only after
// `unzip -t` has checked that member's CRC: its line must say OK.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { run, sha256File } from "../tiger/archive.mjs";
import { HISTORY_SOURCES, mirrorPath } from "./sources.ts";

/** @import {HistoryManifest, HistorySourceId} from "./sources.ts" */

const TOLERANT = { ok: (/** @type {number} */ code) => code <= 2 };

/** Zip member names. @param {string} zip */
export async function listZip(zip) {
  const r = await run("unzip", "unzip", ["-Z1", zip], TOLERANT);
  const names = r.stdout.split("\n").filter(Boolean);
  if (!names.length) throw new Error(`${zip}: no members listed`);
  return names;
}

/**
 * One zip member's bytes, after its CRC tests good.
 * @param {string} zip
 * @param {string} name
 */
export async function readMember(zip, name) {
  const t = await run("unzip", "unzip", ["-t", zip, name], TOLERANT);
  const line = t.stdout.split("\n").find((l) => l.includes(`testing: ${name} `));
  if (!line?.trimEnd().endsWith("OK"))
    throw new Error(`${zip}: member ${name} did not test OK (${line?.trim() ?? "not found"})`);
  // Bytes straight from the child: archive.mjs's run() decodes stdout as
  // TextDecoder("latin1"), which is windows-1252 and so not byte-preserving.
  const p = Bun.spawn(["unzip", "-p", zip, name], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(p.stdout).arrayBuffer(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  if (code > 2)
    throw new Error(`unzip -p ${zip} ${name} exited ${String(code)}: ${err.slice(0, 300)}`);
  return new Uint8Array(out);
}

/**
 * A mirrored source's file path, after its sha256 matches the manifest.
 * @param {string} root
 * @param {HistoryManifest} manifest
 * @param {HistorySourceId} id
 */
export function verifiedSource(root, manifest, id) {
  const spec = HISTORY_SOURCES.find((s) => s.id === id);
  const entry = manifest.entries.find((e) => e.id === id);
  if (!spec || !entry) throw new Error(`${id}: not in the mirror's manifest (run fetch.mjs)`);
  const file = join(root, mirrorPath(spec));
  if (!existsSync(file)) throw new Error(`${id}: ${file} missing`);
  const sha = sha256File(file);
  if (sha !== entry.sha256)
    throw new Error(`${id}: ${file} sha256 ${sha} differs from the manifest's ${entry.sha256}`);
  return file;
}

/**
 * One shapefile's raw member bytes out of a zip, found by its .shp's stem.
 * @param {string} zip
 * @param {(name: string) => boolean} pick  which .shp
 */
export async function shapefileMembers(zip, pick) {
  const names = (await listZip(zip)).filter((n) => !n.startsWith("__MACOSX/"));
  const shps = names.filter((n) => n.toLowerCase().endsWith(".shp") && pick(n));
  if (shps.length !== 1)
    throw new Error(`${zip}: expected one .shp, found ${JSON.stringify(shps)}`);
  const stem = (shps[0] ?? "").slice(0, -4);
  /** @param {string} ext */
  const find = (ext) => names.find((n) => n.toLowerCase() === `${stem}.${ext}`.toLowerCase());
  /** @param {string} ext @returns {Promise<Uint8Array | null>} */
  const read = async (ext) => {
    const n = find(ext);
    return n ? await readMember(zip, n) : null;
  };
  const shp = await read("shp");
  const dbf = await read("dbf");
  const prj = await read("prj");
  if (!shp || !dbf || !prj) throw new Error(`${zip}: ${stem} lacks its .shp, .dbf or .prj`);
  return { stem, shp, dbf, prj, cpg: await read("cpg") };
}
