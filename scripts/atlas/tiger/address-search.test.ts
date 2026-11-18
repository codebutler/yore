// searchAddress (apps/atlas/address-search.ts) over real discs, read as the
// routing worker reads them: the committed statewide CT 1992 ISO
// (test-fixtures/atlas-1992-ct.iso), and Middlesex County 2000 and 2006 built
// from the committed records into a temporary disc tree. The ISO is read
// through the `internal/` ISO parser and the discs are built with disc.ts, so
// this test lives under scripts/.

import { required as requiredFixtureValue } from "../../../sdk/std/testing/required.ts";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tigerFilesFromIso } from "./iso-files.ts";
import {
  SAME_PLACE_METERS,
  searchAddress,
  type AddressAnswer,
} from "../../../apps/atlas/address-search.ts";
import type { TigerFiles } from "../../../apps/atlas/tiger-files.ts";
import { haversineMeters } from "../../../apps/atlas/network.ts";
import { interpolate, routeAliases } from "../../../apps/atlas/tiger/address.ts";
import { openAddressShard } from "../../../apps/atlas/tiger/address3.ts";
import type { AddressShard } from "../../../apps/atlas/tiger/format.ts";
import { openTigerSource, type TigerSource } from "../../../apps/atlas/tiger/plan.ts";
import { assembleCounty } from "./county.ts";
import { DISC_PATHS, TigerDiscBuild } from "./disc.ts";
import { ctFiles } from "./fixture.ts";
import type { Vintage } from "./reader.ts";

const COW_HILL_1992 = 113891510;

interface Disc {
  files: TigerFiles;
  src: TigerSource;
  shards: (state: string) => Promise<AddressShard>;
}

async function open(files: TigerFiles): Promise<Disc> {
  const readers = new Map<string, Promise<AddressShard>>();
  const src = await openTigerSource(files);
  return {
    files,
    src,
    shards: (st) => {
      const blob = files.address[st];
      if (!blob) return Promise.reject(new Error(`no shard for ${st}`));
      let r = readers.get(st);
      if (!r) readers.set(st, (r = openAddressShard(blob, (id) => src.homeTile(id))));
      return r;
    },
  };
}

/** The committed CT 1992 ISO's files as Blobs (as the worker gets them). */
function isoFiles(): Promise<TigerFiles> {
  return tigerFilesFromIso(
    new Uint8Array(readFileSync(join(import.meta.dir, "../../../test-fixtures/atlas-1992-ct.iso"))),
  );
}

/** The committed street-format CT 1992 ISO's files. */
function streetIsoFiles(): Promise<TigerFiles> {
  return tigerFilesFromIso(
    new Uint8Array(
      readFileSync(join(import.meta.dir, "../../../test-fixtures/atlas-1992-ct-street.iso")),
    ),
  );
}

const root = mkdtempSync(join(tmpdir(), "tiger-address-search-"));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Middlesex County, CT, of one vintage, built into a disc tree and read back. */
function middlesexFiles(year: 2000 | 2006): TigerFiles {
  const disc = join(root, `disc-${String(year)}`);
  const b = new TigerDiscBuild({
    year,
    work: join(root, `work-${String(year)}`),
    bucketDeg: 0.1,
    tileDeg: 0.05,
  });
  b.addCounty("09", "007", ctFiles(year));
  b.endCounties();
  b.buildRouting(disc, ["09"]);
  const blob = (path: string) => new Blob([readFileSync(join(disc, path))]);
  return {
    format: "pmtiles",
    year,
    graph: blob(DISC_PATHS.graph),
    graphGeom: blob(DISC_PATHS.graphGeom),
    local: blob(DISC_PATHS.local),
    places: blob(DISC_PATHS.places),
    highways: blob(DISC_PATHS.highways),
    address: { "09": blob(DISC_PATHS.address.replace("{ss}", "09")) },
  };
}

const discs = new Map<number, Disc>();
beforeAll(async () => {
  discs.set(1992, await open(await isoFiles()));
  discs.set(2000, await open(middlesexFiles(2000)));
  discs.set(2006, await open(middlesexFiles(2006)));
}, 240_000);

function find(
  year: number,
  query: string,
  edition = `atlas-${String(year)}`,
): Promise<AddressAnswer> {
  const d = requiredFixtureValue(discs.get(year), "expected discs.get(year)");
  return searchAddress(d.src, d.shards, edition, query);
}

function hitsOf(a: AddressAnswer) {
  if (a.kind !== "hits") throw new Error(`expected hits, got ${JSON.stringify(a)}`);
  return a.hits;
}

describe("address search on the CT discs", () => {
  test("one address is one row; alike rows name their block", async () => {
    // Clinton files "100 Route 81" on two adjacent 1992 chains 82 m apart (one
    // address) and on a block 2.2 km south (another).
    for (const year of [1992, 2006]) {
      const hits = hitsOf(await find(year, "100 Route 81, Clinton"));
      expect(hits.length).toBe(2);
      expect(new Set(hits.map((h) => h.label)).size).toBe(1);
      expect(new Set(hits.map((h) => h.detail)).size).toBe(2);
      for (const h of hits) expect(h.detail).toMatch(/ · nos\. \d+–\d+$/);
      const [a, b] = hits;
      expect(
        haversineMeters(
          requiredFixtureValue(a, "expected a").lon,
          requiredFixtureValue(a, "expected a").lat,
          requiredFixtureValue(b, "expected b").lon,
          requiredFixtureValue(b, "expected b").lat,
        ),
      ).toBeGreaterThan(SAME_PLACE_METERS);
    }
    // A single match keeps its plain detail.
    expect(
      requiredFixtureValue(
        hitsOf(await find(1992, "199 Cow Hill Road, Clinton, CT"))[0],
        'expected hitsOf(await find(1992, "199 Cow Hill Road, Clinton, CT"))[0]',
      ).detail,
    ).toBe("Clinton, CT 06413");
  }, 60_000);

  test("finds Cow Hill", async () => {
    const hits = hitsOf(await find(1992, "199 Cow Hill Road, Clinton, CT"));
    expect(hits.length).toBe(1);
    const h = requiredFixtureValue(hits[0], "expected hits[0]");
    expect(h.label).toBe("199 Cow Hill Rd");
    expect(h.detail.startsWith("Clinton, CT 06413")).toBe(true);
    expect(h.detail).not.toContain("approx.");
    // Known answer: the point is the county chain's (L 195–203, halfway,
    // 12 m left), so the tile's line runs start node → end node.
    const c = requiredFixtureValue(
      assembleCounty(ctFiles(1992 as Vintage), 1992, "09", "007").chains.find(
        (x) => x.tlid === COW_HILL_1992,
      ),
      'expected assembleCounty(ctFiles(1992 as Vintage), 1992, "09", "007").chains.fin',
    );
    const r = requiredFixtureValue(
      c.ranges.find((x) => x.side === "L" && x.from === 195),
      'expected c.ranges.find((x) => x.side === "L" && x.from === 195)',
    );
    const want = interpolate(
      { ...r, core: "", dirp: "", type: "", dirs: "", tlid: c.tlid, tile: [0, 0] },
      199,
      c.pts,
    );
    expect(haversineMeters(h.lon, h.lat, want.lon, want.lat)).toBeLessThan(0.5);
    expect(h.extent).toBeDefined();
  }, 60_000);

  test("without the street type", async () => {
    const hits = hitsOf(await find(1992, "199 Cow Hill, Clinton"));
    expect(hits.map((h) => h.label)).toEqual(["199 Cow Hill Rd"]);
  }, 60_000);

  test("not found", async () => {
    expect(await find(1992, "99999 Cow Hill Road, Clinton, CT")).toEqual({
      kind: "notFound",
      year: 1992,
    });
  }, 60_000);

  test("bare", async () => {
    expect(await find(1992, "123 Main St")).toEqual({ kind: "needLocality" });
  }, 60_000);

  // The brief's "1 Main St, CT" is ruling 4's needLocality (a state is not a
  // town or ZIP, address.test.ts), so several towns come from a ZIP that
  // spans them: 06355 is Mystic and West Mystic, either side of the river.
  test("several", async () => {
    const hits = hitsOf(await find(1992, "1 Main St, 06355"));
    expect(hits.length).toBeGreaterThan(1);
    const towns = hits.map((h) =>
      requiredFixtureValue(h.detail.split(",")[0], 'expected h.detail.split(",")[0]'),
    );
    expect(new Set(towns).size).toBeGreaterThan(1);
    expect(towns).toEqual(towns.slice().sort((a, b) => a.localeCompare(b)));
  }, 60_000);

  test("unsupported number", async () => {
    expect(await find(1992, "10-01 Cow Hill Road, Clinton, CT")).toEqual({
      kind: "notFound",
      year: 1992,
    });
  }, 60_000);

  test("an edition without addresses", async () => {
    const d = requiredFixtureValue(discs.get(1992), "expected discs.get(1992)");
    expect(await searchAddress(d.src, d.shards, "base", "199 Cow Hill Rd, Clinton")).toEqual({
      kind: "needTiger",
    });
    expect(await searchAddress(d.src, d.shards, "atlas-data", "199 Cow Hill Rd, Clinton")).toEqual({
      kind: "needTiger",
    });
    expect(await searchAddress(null, d.shards, "atlas-2000", "199 Cow Hill Rd, Clinton")).toEqual({
      kind: "noAddressData",
      year: 2000,
    });
    // A query that is no address lists nothing and never asks.
    expect(await searchAddress(null, d.shards, "base", "Middletown")).toEqual({
      kind: "hits",
      hits: [],
    });
  }, 60_000);

  test("approx. on an imputed range (2006), never on 1992", async () => {
    const hits = hitsOf(await find(2006, "181 Cow Hill Rd, Clinton, CT"));
    expect(hits.map((h) => h.detail)).toEqual(["Clinton, CT 06413 · approx."]);
    for (const h of hitsOf(await find(1992, "199 Cow Hill Rd, Clinton, CT")))
      expect(h.detail).not.toContain("approx.");
  }, 60_000);

  // However a numbered route is typed, an address on it is found: every
  // spelling finds the same sides as the spelling the county filed.
  for (const year of [1992, 2000, 2006] as const)
    test(`route spellings (${String(year)})`, async () => {
      const d = requiredFixtureValue(discs.get(year), "expected discs.get(year)");
      const shard = await d.shards("09");
      const clinton = requiredFixtureValue(
        d.src.places.localities.find((l) => l.kind === "cousub" && l.name === "Clinton"),
        'expected d.src.places.localities.find( (l) => l.kind === "cousub" && l.name ===',
      );
      const cases: [string, string, string[]][] = [
        ["US", "1", ["US 1", "US Hwy 1", "United States Highway 1", "US Route 1", "Route 1"]],
        ["S", "81", ["CT 81", "Route 81", "State Highway 81", "State Hwy 81", "Rte 81"]],
      ];
      for (const [kind, n, typed] of cases) {
        let filed: { core: string; from: number } | null = null;
        for (const core of routeAliases(`${kind === "US" ? "US" : "CT"} ${n}`)) {
          const e = (await shard.lookup(core)).find((x) => x.cousub === clinton.code && x.from > 0);
          if (e) {
            filed = { core, from: e.from };
            break;
          }
        }
        if (!filed) throw new Error(`${String(year)}: no ${kind} ${n} address in Clinton`);
        const want = hitsOf(await find(year, `${String(filed.from)} ${filed.core}, Clinton`)).map(
          (h) => h.id,
        );
        expect(want.length).toBeGreaterThan(0);
        for (const t of typed)
          expect(
            hitsOf(await find(year, `${String(filed.from)} ${t}, Clinton`)).map((h) => h.id),
          ).toEqual(want);
      }
    }, 60_000);
});

// The same COW HILL-style cases on the street-format fixture: chain ids stand
// for TLIDs, so the ids differ but the answers read the same.
describe("address search on the street CT 1992 disc", () => {
  let street: Disc;
  beforeAll(async () => {
    street = await open(await streetIsoFiles());
  }, 120_000);
  const ask = (q: string) => searchAddress(street.src, street.shards, "atlas-1992", q);

  test("finds Cow Hill, with and without the type", async () => {
    const hits = hitsOf(await ask("199 Cow Hill Road, Clinton, CT"));
    expect(hits.map((h) => [h.label, h.detail])).toEqual([
      ["199 Cow Hill Rd", "Clinton, CT 06413"],
    ]);
    expect(hitsOf(await ask("199 Cow Hill, Clinton")).map((h) => h.label)).toEqual([
      "199 Cow Hill Rd",
    ]);
    const v1 = hitsOf(await find(1992, "199 Cow Hill Road, Clinton, CT"));
    const h = requiredFixtureValue(hits[0], "hit");
    const w = requiredFixtureValue(v1[0], "v1 hit");
    expect(haversineMeters(h.lon, h.lat, w.lon, w.lat)).toBeLessThan(6);
  }, 120_000);

  test("one address is one row; alike rows name their block", async () => {
    const hits = hitsOf(await ask("100 Route 81, Clinton"));
    expect(hits.length).toBe(2);
    for (const h of hits) expect(h.detail).toMatch(/ · nos\. \d+–\d+$/);
  }, 120_000);

  test("not found, bare, unsupported", async () => {
    expect(await ask("99999 Cow Hill Road, Clinton, CT")).toEqual({ kind: "notFound", year: 1992 });
    expect(await ask("123 Main St")).toEqual({ kind: "needLocality" });
    expect(await ask("10-01 Cow Hill Road, Clinton, CT")).toEqual({
      kind: "notFound",
      year: 1992,
    });
  }, 120_000);
});
