// scripts/atlas/nhpn/load.mjs
// The NHPN editions' impure half: a year's member fetched once into the
// mirror (an HTTP range of its NTAD archive, 206 checked, inflated, its
// sha256 checked against sources.ts) and its files read out of it; and, for
// the measurement only, TIGER/Line 1999's ramps (A63) for a state, read from
// the local TIGER source mirror (tiger/mirror.mjs; the NAS holds 1999).
//
// One request at a time, no retries: a failure stops with the year named.

/** @import {NhpnSource} from "./sources.ts" */
/** @import {NhpnFiles} from "./read.ts" */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { run, sha256File } from "../tiger/archive.mjs";
import { readRecords } from "../tiger/reader.ts";
import { extractMember, memberRange, refuseHtml } from "../history/sources.ts";
import { listZip, readMember } from "../history/zip.mjs";
import { NHPN_USER_AGENT, nhpnMirrorPath } from "./sources.ts";

/**
 * The year's member in the mirror, fetched first when absent. Throws when a
 * present file's sha256 is not the pinned one (the mirror is never silently
 * rewritten) or a fetched one's is not.
 * @param {string} root
 * @param {NhpnSource} s
 * @param {(msg: string) => void} [log]
 */
export async function ensureMember(root, s, log = () => {}) {
  const file = join(root, nhpnMirrorPath(s));
  if (existsSync(file)) {
    const sha = sha256File(file);
    if (sha !== s.sha256)
      throw new Error(`nhpn ${String(s.year)}: ${file} has sha256 ${sha}, not ${s.sha256}`);
    return file;
  }
  mkdirSync(dirname(file), { recursive: true });
  const ranged = `${file}.range`;
  rmSync(ranged, { force: true });
  log(
    `[nhpn ${String(s.year)}] fetching ${s.member.name} (${String(s.member.compressed)} bytes) from ${s.url}`,
  );
  const r = await run(
    "download",
    "curl",
    [
      "-sS",
      "--proto",
      "=https",
      "--max-time",
      "900",
      "-A",
      NHPN_USER_AGENT,
      "-r",
      memberRange(s.member),
      "-o",
      ranged,
      "-w",
      "%{http_code}",
      s.url,
    ],
    { ok: () => true },
  );
  const status = r.code === 0 ? Number(r.stdout.trim()) || 0 : 0;
  if (status !== 206) {
    rmSync(ranged, { force: true });
    throw new Error(
      `nhpn ${String(s.year)}: HTTP ${String(status)} for a ranged read of ${s.url} (expected 206)`,
    );
  }
  const bytes = readFileSync(ranged);
  refuseHtml(bytes.subarray(0, 512), `nhpn ${String(s.year)}`);
  writeFileSync(`${file}.part`, extractMember(bytes, s.member, `nhpn ${String(s.year)}`));
  rmSync(ranged, { force: true });
  const sha = sha256File(`${file}.part`);
  if (sha !== s.sha256) {
    rmSync(`${file}.part`, { force: true });
    throw new Error(`nhpn ${String(s.year)}: fetched member has sha256 ${sha}, not ${s.sha256}`);
  }
  renameSync(`${file}.part`, file);
  return file;
}

/**
 * A vintage's files out of its member zip, by layout: the one link shapefile
 * and, but for 2004, its link table.
 * @param {string} zip
 * @param {NhpnSource} s
 * @returns {Promise<NhpnFiles>}
 */
export async function readMemberFiles(zip, s) {
  const names = await listZip(zip);
  /** @param {RegExp} re */
  const one = (re) => {
    const hits = names.filter((n) => re.test(n));
    if (hits.length !== 1)
      throw new Error(
        `nhpn ${String(s.year)}: ${String(re)} matches ${JSON.stringify(hits)} in ${zip}`,
      );
    return /** @type {string} */ (hits[0]);
  };
  const stem = {
    t01: /(^|\/)NHPN_1996\.shp$/,
    tl1: /(^|\/)NHPN_1997\.shp$/,
    "tl1-line": /(^|\/)NHPN_1999\.shp$/,
    lin: /(^|\/)nhpnlin\.shp$/,
  }[s.layout];
  const shp = one(stem);
  const base = shp.slice(0, -4);
  const table = {
    t01: /(^|\/)NHPN_T01\.DBF$/,
    tl1: /(^|\/)NHPN_TL1\.DBF$/,
    "tl1-line": /(^|\/)nhpn_tl1\.dbf$/,
    lin: null,
  }[s.layout];
  return {
    shp: await readMember(zip, shp),
    dbf: await readMember(zip, `${base}.dbf`),
    prj: new TextDecoder().decode(await readMember(zip, `${base}.prj`)),
    table: table === null ? null : await readMember(zip, one(table)),
  };
}

/**
 * TIGER/Line 1999's ramp (A63) points in one state, degrees — every chain's
 * ends and shape points (RT1 + RT2) — from the TIGER source mirror's county
 * archives (<mirror>/1999/TIGER1999/<ST>/*.zip).
 * @param {string} mirror
 * @param {string} postal  e.g. "CT"
 * @returns {Promise<[number, number][]>}
 */
export async function tigerRamps1999(mirror, postal) {
  const dir = join(mirror, "1999", "TIGER1999", postal);
  const zips = readdirSync(dir)
    .filter((f) => /^tgr\d{5}\.zip$/i.test(f))
    .sort();
  if (!zips.length) throw new Error(`${dir}: no county archives`);
  /** @type {[number, number][]} */
  const out = [];
  const deg = (/** @type {[number, number]} */ p) => /** @type {[number, number]} */ ([
    p[0] / 1e6,
    p[1] / 1e6,
  ]);
  for (const z of zips) {
    const zip = join(dir, z);
    const names = await listZip(zip);
    /** @param {RegExp} re */
    const text = async (re) => {
      const n = names.find((x) => re.test(x));
      return n ? { n, t: new TextDecoder("latin1").decode(await readMember(zip, n)) } : null;
    };
    const rt1 = await text(/\.RT1$/i);
    if (!rt1) throw new Error(`${zip}: no RT1`);
    const ramps = new Set();
    for (const r of readRecords(rt1.t, "1", 1999, rt1.n))
      if (r.cfcc === "A63" || r.cfcc === "P63") {
        ramps.add(r.tlid);
        out.push(deg(r.from), deg(r.to));
      }
    const rt2 = await text(/\.RT2$/i);
    if (rt2)
      for (const r of readRecords(rt2.t, "2", 1999, rt2.n))
        if (ramps.has(r.tlid)) for (const p of r.pts) out.push(deg(p));
  }
  return out;
}
