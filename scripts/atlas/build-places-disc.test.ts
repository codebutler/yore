import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync, inflateRawSync } from "node:zlib";
import { getPackage } from "../../sdk/system/packages/internal/registry.ts";
import { manifest } from "../../apps/atlas/manifest.ts";
import {
  decodeFeatures,
  decodeParksBody,
  readElevationIndex,
  readParksHeader,
  type ElevationCell,
  type ParkRow,
  type PlaceRow,
} from "../../apps/atlas/places/format.ts";
import { isoMeta, isoReader } from "./tiger/iso-files.ts";
import {
  assemblePlaces,
  cellsOf,
  ELEVATION_FILE,
  FEATURES_FILE,
  PARKS_FILE,
} from "./build-places-disc.mjs";

// Building a disc shells out to xorriso.
const BUILD_MS = 60_000;
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

const row = (id: number, name: string, lon: number, lat: number): PlaceRow => ({
  id,
  name,
  cls: "Summit",
  state: "CT",
  county: "Middlesex",
  lon,
  lat,
  elev: 100,
  pop: 0,
  year: 0,
  nhl: false,
});
const cell = (west: number, south: number): ElevationCell => ({
  west,
  south,
  samples: Int16Array.from({ length: 61 * 61 }, (_, i) => i % 500),
});

describe("the places disc", () => {
  test("cells: one per 1° holding a row, sorted", () => {
    expect(
      cellsOf([row(1, "a", -72.5, 41.5), row(2, "b", -72.1, 41.9), row(3, "c", -73.5, 40.1)]),
    ).toEqual([
      [-74, 40],
      [-73, 41],
    ]);
  });

  test(
    "is deterministic and reads back",
    async () => {
      const parts = {
        rows: [row(2, "Bear Hill", -72.4, 41.4), row(1, "Apple Hill", -72.6, 41.6)],
        cells: [cell(-73, 41)],
        counts: {},
      };
      const a = assemblePlaces(parts);
      const b = assemblePlaces({ ...parts, rows: parts.rows.slice().reverse() });
      expect(sha(a.iso)).toBe(sha(b.iso));
      const file = await isoReader(a.iso);
      const meta = isoMeta(file) as { format: string; places: Record<string, unknown> };
      expect(meta).toEqual({
        format: "places",
        places: { file: FEATURES_FILE, elevation: ELEVATION_FILE, features: 2, cells: 1 },
      });
      const t = decodeFeatures(
        JSON.parse(new TextDecoder().decode(gunzipSync(file(`/${FEATURES_FILE}`)))),
      );
      expect(t.name).toEqual(["Apple Hill", "Bear Hill"]);
      expect([...readElevationIndex(file(`/${ELEVATION_FILE}`)).cells.keys()]).toEqual(["-73,41"]);
    },
    BUILD_MS,
  );

  test(
    "writes /places/parks.bin deterministically when parks are given",
    async () => {
      const parks: ParkRow[] = [
        {
          name: "Hubbard Park",
          state: "CT",
          tier: 1,
          rings: [{ lon: [-72.84, -72.82, -72.82], lat: [41.55, 41.55, 41.57] }],
        },
        {
          name: "Sleeping Giant",
          state: "CT",
          tier: 0,
          rings: [{ lon: [-72.9, -72.88, -72.88], lat: [41.42, 41.42, 41.44] }],
        },
      ];
      const base = {
        rows: [row(1, "Apple Hill", -72.6, 41.6)],
        cells: [cell(-73, 41)],
        counts: {},
      };
      const a = assemblePlaces({ ...base, parks });
      const b = assemblePlaces({ ...base, parks: parks.slice().reverse() });
      expect(sha(a.iso)).toBe(sha(b.iso));

      const file = await isoReader(a.iso);
      const meta = isoMeta(file) as { format: string; places: Record<string, unknown> };
      expect(meta).toEqual({
        format: "places",
        places: {
          file: FEATURES_FILE,
          elevation: ELEVATION_FILE,
          features: 1,
          cells: 1,
          parks: PARKS_FILE,
          parkCount: 2,
        },
      });
      const rawParks = file(`/${PARKS_FILE}`);
      const hdr = readParksHeader(rawParks);
      const table = decodeParksBody(
        new Uint8Array(inflateRawSync(rawParks.subarray(hdr.bodyOffset))),
      );
      expect(table.name).toEqual(["Sleeping Giant", "Hubbard Park"]);
      expect(Array.from(table.tier)).toEqual([0, 1]);
    },
    BUILD_MS,
  );

  test("the committed Connecticut fixture matches its report", async () => {
    const iso = new Uint8Array(readFileSync("test-fixtures/atlas-places-ct.iso"));
    const report = JSON.parse(readFileSync("test-fixtures/atlas-places-ct.iso.json", "utf8")) as {
      bytes: number;
      sha256: string;
      states: string[];
    };
    expect(report.states).toEqual(["CT"]);
    expect(iso.length).toBe(report.bytes);
    expect(sha(iso)).toBe(report.sha256);
    const file = await isoReader(iso);
    const t = decodeFeatures(
      JSON.parse(new TextDecoder().decode(gunzipSync(file(`/${FEATURES_FILE}`)))),
    );
    expect(t.states).toEqual(["CT"]);
    const mill = t.name.indexOf("Gillette's Grist Mill");
    expect(mill).toBeGreaterThan(-1);
    expect(t.year[mill]).toBe(1977);
  });
});

describe("the atlas-places package", () => {
  test("the registry row waits for publishing", () => {
    expect(getPackage("atlas-places")).toEqual({
      pkgId: "atlas-places",
      title: "Atlas Places",
      isoName: "atlas-places.iso",
      channel: true,
      url: "https://pc-previews.eric-c6b.workers.dev/packages/atlas-places/1.iso",
      bytes: 0,
      sha256: "0".repeat(64),
      version: 1,
      volumeName: "Atlas Places",
    });
  });

  test("Atlas lists it, optional", () => {
    expect(manifest.packages.find((p) => p.id === "atlas-places")).toMatchObject({
      optional: true,
      group: "Extras",
    });
  });
});
