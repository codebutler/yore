// scripts/atlas/places/agf-parks.ts
// Reads the PhoneDisc Streets '97 / Atlas*GIS polygon park layers
// (US_PARKS.AG_/AI_ and PARKS.AGF/AIF) from STREETS.iso into ParkRow records,
// shifting NAD27 (CONUS/AK) and Old Hawaiian vertices to NAD83.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atIndex } from "../../../apps/atlas/must.ts";
import type { ParkRing, ParkRow, ParkTier } from "../../../apps/atlas/places/format.ts";
import { STREETS_ISO_SHA256 } from "../build-tiger94-edition.mjs";
import { sha256File } from "../tiger/archive.mjs";
import { inHawaiiGrid, nad27ToNad83Covered, oldHawaiianToNad83 } from "../tiger/datum.ts";
import { expandSzdd } from "../tiger94/szdd.ts";

const AIF_HEADER = 0xfe;
const AIF_STRIDE = 73;
const AIF_TRAILER = 2;
const AGF_COUNT_OFFSET = 0xb2;
const E6 = 1e6;

function toNad83Deg(lonUdeg: number, latUdeg: number): [number, number] {
  const shifted =
    nad27ToNad83Covered(lonUdeg, latUdeg) ??
    (inHawaiiGrid(lonUdeg, latUdeg) ? oldHawaiianToNad83(lonUdeg, latUdeg) : null);
  if (!shifted) {
    throw new Error(
      `parks: point (${String(lonUdeg)}, ${String(latUdeg)}) lies outside NAD27 and Hawaii datum grids`,
    );
  }
  return [shifted[0] / E6, shifted[1] / E6];
}

function isAlaskaPoint(lon: number, lat: number): boolean {
  return lon <= -130 && lat >= 51;
}

/**
 * Parses one decompressed Atlas*GIS `.AIF`/`.AGF` polygon layer into `ParkRow`s.
 */
export function readAgfParks(index: Uint8Array, geometry: Uint8Array, tier: ParkTier): ParkRow[] {
  if (geometry.length < AGF_COUNT_OFFSET + 4) {
    throw new Error("parks: truncated Atlas*GIS geometry header");
  }
  if (index.length < AIF_HEADER + AIF_TRAILER) {
    throw new Error("parks: truncated Atlas*GIS index header");
  }
  const dv = new DataView(index.buffer, index.byteOffset, index.byteLength);
  const agdv = new DataView(geometry.buffer, geometry.byteOffset, geometry.byteLength);
  const count = agdv.getUint32(AGF_COUNT_OFFSET, true);
  const recordsEnd = AIF_HEADER + count * AIF_STRIDE;
  if (index.length !== recordsEnd + AIF_TRAILER || dv.getUint16(recordsEnd, true) !== 0) {
    throw new Error("invalid Atlas*GIS parks index");
  }

  const latin1 = new TextDecoder("latin1");
  const rows: ParkRow[] = [];

  for (let at = AIF_HEADER; at < recordsEnd; at += AIF_STRIDE) {
    const nameOff = dv.getUint32(at + 2, true);
    const nameLen = dv.getUint16(at + 6, true);
    if (
      nameLen === 0 ||
      nameOff + nameLen > geometry.length ||
      atIndex(geometry, nameOff + nameLen - 1) !== 0
    ) {
      throw new Error("parks: invalid Atlas*GIS record name slice");
    }
    const label = latin1.decode(geometry.subarray(nameOff, nameOff + nameLen - 1));
    const sep = label.indexOf("\x04");
    const name = (sep >= 0 ? label.slice(0, sep) : label).trim();
    let state = (sep >= 0 ? label.slice(sep + 1) : "").trim();

    const geomOff = dv.getUint32(at + 8, true);
    const geomLen = dv.getUint16(at + 12, true);
    if (geomLen < 4 || geomOff + geomLen > geometry.length) {
      throw new Error(`parks: invalid Atlas*GIS geometry slice for ${name || "(unnamed)"}`);
    }

    const partCount = agdv.getUint32(geomOff, true);
    let pos = geomOff + 4;
    const rings: ParkRing[] = [];
    let hasPoints = false;
    let allAlaska = true;

    for (let p = 0; p < partCount; p++) {
      let flag = 0;
      if (p > 0) {
        if (pos + 4 > geomOff + geomLen) throw new Error("parks: truncated part flag");
        flag = agdv.getUint32(pos, true);
        pos += 4;
        if (flag !== 0 && flag !== 1) {
          throw new Error(`parks: unsupported part flag ${String(flag)}`);
        }
      }
      if (pos + 4 > geomOff + geomLen) throw new Error("parks: truncated part point count");
      const plen = agdv.getUint32(pos, true);
      pos += 4;
      if (pos + plen * 8 > geomOff + geomLen) throw new Error("parks: truncated part vertices");

      const lon: number[] = [];
      const lat: number[] = [];
      for (let k = 0; k < plen; k++) {
        const rawX = agdv.getInt32(pos, true);
        const rawY = agdv.getInt32(pos + 4, true);
        pos += 8;
        const [xDeg, yDeg] = toNad83Deg(rawX, rawY);
        hasPoints = true;
        if (!isAlaskaPoint(xDeg, yDeg)) allAlaska = false;
        lon.push(xDeg);
        lat.push(yDeg);
      }
      rings.push({ hole: flag === 1, lon, lat });
    }

    if (pos !== geomOff + geomLen) {
      throw new Error(
        `parks: geometry length mismatch (${String(pos - geomOff)} vs ${String(geomLen)})`,
      );
    }
    if (state === "" && hasPoints && allAlaska) state = "AK";

    rows.push({ name, state, tier, rings });
  }

  return rows;
}

/**
 * Extracts and decodes `US_PARKS` (tier 0) and `PARKS` (tier 1) from a verified `STREETS.iso`.
 */
export function readStreetsIsoParks(isoPath: string, states?: readonly string[]): ParkRow[] {
  const isoSha = sha256File(isoPath);
  if (isoSha !== STREETS_ISO_SHA256) {
    throw new Error(`${isoPath}: sha256 ${isoSha}, not the STREETS disc's ${STREETS_ISO_SHA256}`);
  }
  const dir = mkdtempSync(join(tmpdir(), "atlas-parks-"));
  try {
    const usAiPath = join(dir, "us_parks.ai_");
    const usAgPath = join(dir, "us_parks.ag_");
    const pAifPath = join(dir, "parks.aif");
    const pAgfPath = join(dir, "parks.agf");
    execFileSync(
      "xorriso",
      [
        "-osirrox",
        "on",
        "-indev",
        isoPath,
        "-extract",
        "/US_PARKS.AI_",
        usAiPath,
        "-extract",
        "/US_PARKS.AG_",
        usAgPath,
        "-extract",
        "/PARKS.AIF",
        pAifPath,
        "-extract",
        "/PARKS.AGF",
        pAgfPath,
      ],
      { stdio: "pipe" },
    );

    const usAi = expandSzdd(new Uint8Array(readFileSync(usAiPath))).bytes;
    const usAg = expandSzdd(new Uint8Array(readFileSync(usAgPath))).bytes;
    const pAif = new Uint8Array(readFileSync(pAifPath));
    const pAgf = new Uint8Array(readFileSync(pAgfPath));

    const all = [...readAgfParks(usAi, usAg, 0), ...readAgfParks(pAif, pAgf, 1)];
    if (!states?.length) return all;
    const keep = new Set(states);
    return all.filter((r) => keep.has(r.state));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
