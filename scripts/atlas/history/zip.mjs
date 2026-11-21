// scripts/atlas/history/zip.mjs
// Reading the mirrored sources: a file checked against the mirror's manifest,
// and members of its zips (unzip shell-outs). Shared by fetch.mjs,
// fetch-ct-fixture.mjs and build-history-disc.mjs.
//
// Newberry's Gen001 zip is slightly damaged: unzip reports "12104 extra
// bytes at beginning or within zipfile" and "bad zipfile offset (local
// header sig)" on its first entry, re-compensates, and then reads every
// member with a good CRC, but exits 1 (listing) or 2 (extracting).
// Debian's and Ubuntu's unzip (6.0 with the zip-bomb patch, the CI runner's)
// go further on the same zip: after re-compensating, some members print
// "error: not enough memory for bomb detection" and exit 4, with every byte
// written. So unzip's exit is not the check: a member is read whatever the
// exit below 3, or 4 with only that message, and its bytes must then have
// the length and CRC-32 the zip's central directory lists (`unzip -lv`).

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

/** The zip-bomb patch's failure on a re-compensated zip (Debian/Ubuntu unzip). */
export const BOMB_CHECK_FAILED = "error: not enough memory for bomb detection";

/**
 * Whether an unzip exit leaves its output to the CRC check: below 3, or 4
 * with only the zip-bomb patch's memory failure to say for itself.
 * @param {number} code
 * @param {string} output unzip's stdout and stderr
 */
export function exitTolerated(code, output) {
  return code <= 2 || (code === 4 && output.includes(BOMB_CHECK_FAILED));
}

/**
 * The central directory's length and CRC-32 per member, off `unzip -lv`.
 * @param {string} text
 * @returns {Map<string, { length: number, crc: number }>}
 */
export function parseVerboseListing(text) {
  /** @type {Map<string, { length: number, crc: number }>} */
  const out = new Map();
  const row = /^\s*(\d+)\s+\S+\s+\d+\s+\S+\s+\S+\s+\S+\s+([0-9a-f]{8})\s{2}(.+)$/;
  for (const line of text.split("\n")) {
    const m = row.exec(line);
    if (m) out.set(m[3] ?? "", { length: Number(m[1]), crc: parseInt(m[2] ?? "", 16) });
  }
  return out;
}

/**
 * One zip member's bytes, checked against the central directory's length
 * and CRC-32.
 * @param {string} zip
 * @param {string} name
 */
export async function readMember(zip, name) {
  const listing = await run("unzip", "unzip", ["-lv", zip], TOLERANT);
  const want = parseVerboseListing(listing.stdout).get(name);
  if (!want) throw new Error(`${zip}: member ${name} not in its listing`);
  // Bytes straight from the child: archive.mjs's run() decodes stdout as
  // TextDecoder("latin1"), which is windows-1252 and so not byte-preserving.
  const p = Bun.spawn(["unzip", "-p", zip, name], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(p.stdout).arrayBuffer(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  if (!exitTolerated(code, err))
    throw new Error(`unzip -p ${zip} ${name} exited ${String(code)}: ${err.slice(0, 300)}`);
  const bytes = new Uint8Array(out);
  const crc = Bun.hash.crc32(bytes) >>> 0;
  if (bytes.length !== want.length || crc !== want.crc)
    throw new Error(
      `${zip}: member ${name} read ${String(bytes.length)} bytes, CRC ${crc.toString(16)}; ` +
        `its listing says ${String(want.length)}, ${want.crc.toString(16)}`,
    );
  return bytes;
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
