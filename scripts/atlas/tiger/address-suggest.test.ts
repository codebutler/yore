// suggestStreets (apps/atlas/address-suggest.ts) over the committed
// statewide CT 1992 street ISO, read as the routing worker reads it: the
// ranking (typed town, then the map's centre), the house-number fit, one
// row per street and town, the rest of the country without an index, and
// that every address it suggests is the one the address search then finds.
// The ISO is read through the `internal/` ISO parser, so this lives under
// scripts/.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DISC_PATHS, TigerDiscBuild } from "./disc.ts";
import { ctFiles } from "./fixture.ts";
import type { TigerFiles } from "../../../apps/atlas/tiger-files.ts";
import { tigerFilesFromIso } from "./iso-files.ts";
import {
  buildStateStreets,
  memoryStreetIndex,
  streetIndexRows,
  suggestStreets,
  type StreetIndex,
  type StreetSuggestion,
  type SuggestSource,
  type SuggestTrace,
} from "../../../apps/atlas/address-suggest.ts";
import { SAME_PLACE_METERS, searchAddress } from "../../../apps/atlas/address-search.ts";
import { haversineMeters } from "../../../apps/atlas/network.ts";
import { openAddressShard } from "../../../apps/atlas/tiger/address3.ts";
import type { AddressShard } from "../../../apps/atlas/tiger/format.ts";
import { openTigerSource, type TigerSource } from "../../../apps/atlas/tiger/plan.ts";
import {
  BlockCache,
  bytesSource,
  encodeStreetIndex,
  openStreetIndex,
} from "../../../apps/atlas/tiger/street-index.ts";

const CLINTON = { lon: -72.53, lat: 41.28 };
const GROTON = { lon: -72.07, lat: 41.35 };

let src: TigerSource;
let shards: (state: string) => Promise<AddressShard>;
let built: string[];
/** Read the indexes as files (with small blocks, so prefixes span several). */
let fileBacked = true;

/** A suggester over the fixture, building (and counting) indexes as the worker does. */
function source(over: Partial<SuggestSource> = {}): SuggestSource {
  const indexes = new Map<string, Promise<StreetIndex>>();
  return {
    src,
    states: ["09"],
    shard: shards,
    streets(state) {
      let p = indexes.get(state);
      if (!p) {
        built.push(state);
        indexes.set(
          state,
          (p = shards(state).then(async (sh) => {
            const built = await buildStateStreets(src, sh, state);
            if (!fileBacked) return memoryStreetIndex(built);
            // The worker's path: the index written as an ATS1 file and read
            // back a block at a time.
            const bytes = encodeStreetIndex(streetIndexRows(built), 512);
            return openStreetIndex(bytesSource(bytes), new BlockCache(16_384));
          })),
        );
      }
      return p;
    },
    ...over,
  };
}

async function suggest(
  query: string,
  center = CLINTON,
  s: SuggestSource = source(),
  trace?: SuggestTrace,
): Promise<StreetSuggestion[]> {
  const a = await suggestStreets(s, query, center, undefined, trace);
  expect(a.query).toBe(query);
  return a.kind === "suggestions" ? a.items : [];
}

const row = (h: StreetSuggestion): string => `${h.dim ? "~" : ""}${h.label} · ${h.detail}`;

beforeAll(async () => {
  const files = await tigerFilesFromIso(
    new Uint8Array(
      readFileSync(join(import.meta.dir, "../../../test-fixtures/atlas-1992-ct-street.iso")),
    ),
  );
  src = await openTigerSource(files);
  const readers = new Map<string, Promise<AddressShard>>();
  shards = (st) => {
    const blob = files.address[st];
    if (!blob) return Promise.reject(new Error(`no shard for ${st}`));
    let r = readers.get(st);
    if (!r) readers.set(st, (r = openAddressShard(blob, (id) => src.homeTile(id))));
    return r;
  };
  built = [];
});

describe("street suggestions on the CT 1992 disc", () => {
  test("a typed town ranks its streets first, whatever the map shows", async () => {
    const atClinton = await suggest("cow hill, clinton", GROTON);
    expect(row(atClinton[0] as StreetSuggestion)).toBe("Cow Hill Rd · Clinton, CT 06413");
    // A partly typed town does too.
    const partly = await suggest("cow hill, clin", GROTON);
    expect(partly[0]?.detail).toBe("Clinton, CT 06413");
    const atGroton = await suggest("cow hill, groton", CLINTON);
    expect(atGroton[0]?.detail).toBe("Groton, CT 06355");
  });

  test("without a town, the streets nearest the map's centre come first", async () => {
    const fromClinton = await suggest("cow hill rd", CLINTON);
    const fromGroton = await suggest("cow hill rd", GROTON);
    expect(fromClinton[0]?.detail).toBe("Clinton, CT 06413");
    expect(fromGroton[0]?.detail).not.toBe("Clinton, CT 06413");
    const d = (h: StreetSuggestion | undefined) =>
      h ? haversineMeters(GROTON.lon, GROTON.lat, h.lon, h.lat) : Infinity;
    expect(d(fromGroton[0])).toBeLessThan(
      d(fromGroton.find((h) => h.detail.startsWith("Clinton"))),
    );
  });

  test("a house number is kept on the streets that can hold it; the rest are dimmed, after", async () => {
    const items = await suggest("199 cow");
    expect(items.length).toBeGreaterThan(0);
    const clinton = items.find(
      (h) => h.detail === "Clinton, CT 06413" && h.label.endsWith("Cow Hill Rd"),
    );
    expect(clinton && row(clinton)).toBe("199 Cow Hill Rd · Clinton, CT 06413");
    expect(clinton?.house).toBe(199);
    const firstDim = items.findIndex((h) => h.dim);
    if (firstDim >= 0) {
      // Every dimmed street comes after every one that holds the number,
      // and carries no number.
      expect(items.slice(firstDim).every((h) => h.dim && h.house === null)).toBe(true);
      expect(items.slice(firstDim).every((h) => !/^\d/.test(h.label))).toBe(true);
    }
    // A number no street holds: every street dimmed, none numbered.
    const none = await suggest("99999 cow hill");
    expect(none.length).toBeGreaterThan(0);
    expect(none.every((h) => h.dim && h.label === "Cow Hill Rd")).toBe(true);
  });

  test("the street's last word may be a type or a directional, whole or begun", async () => {
    for (const q of ["199 cow hill r", "199 cow hill rd", "199 cow hill road", "199 cow hi"])
      expect((await suggest(q)).map(row)).toContain("199 Cow Hill Rd · Clinton, CT 06413");
    // An ordinal spelled out is the index's "1ST".
    expect((await suggest("first av", CLINTON)).some((h) => h.label.startsWith("1st Ave"))).toBe(
      true,
    );
    // A numbered route typed the way people type it.
    expect((await suggest("route 81, clinton")).some((h) => h.detail.startsWith("Clinton"))).toBe(
      true,
    );
  });

  test("each street is listed once per town, its chains collapsed", async () => {
    for (const q of ["main st", "199 main", "cow hill", "elm"]) {
      const items = await suggest(q);
      const keys = items.map((h) => `${h.label}|${h.detail.split(" · ")[0] ?? ""}`);
      expect(new Set(keys).size).toBe(keys.length);
      expect(items.length).toBeLessThanOrEqual(8);
    }
  });

  test("too little typed, or a number alone, suggests nothing", async () => {
    for (const q of ["", "1", "199", "199 co", "co", "199 1/2"])
      expect(await suggestStreets(source(), q, CLINTON)).toEqual({ kind: "none", query: q });
  });

  test("every numbered suggestion is the address the address search then finds", async () => {
    const s = source();
    for (const q of ["199 cow", "12 main st, essex", "40 elm", "100 route 81"]) {
      for (const h of await suggest(q, CLINTON, s)) {
        if (h.house === null) continue;
        const where = h.detail.split(" · ")[0]?.replace(/ \d{5}$/, "") ?? "";
        const a = await searchAddress(src, shards, "atlas-1992", `${h.label}, ${where}`);
        if (a.kind !== "hits") throw new Error(`${h.label}, ${where}: ${a.kind}`);
        const same = a.hits.find((x) => x.label === h.label && x.detail.startsWith(where));
        expect(same).toBeDefined();
        if (same)
          expect(haversineMeters(same.lon, same.lat, h.lon, h.lat)).toBeLessThan(SAME_PLACE_METERS);
      }
    }
  });

  test("the states searched are indexed once; the rest of the country is looked up, bounded", async () => {
    built.length = 0;
    const s = source();
    await suggest("199 cow", CLINTON, s);
    await suggest("199 cow h", CLINTON, s);
    expect(built).toEqual(["09"]);
    // A disc whose towns lie nowhere near: the state is not indexed, its
    // streets come from direct lookups, at most REST_LOOKUPS of them.
    built.length = 0;
    const far = source({ src: { ...src, places: { ...src.places, localities: [] } } });
    const trace: SuggestTrace = { states: [], built: [], scanned: 0, lookups: 0 };
    const items = await suggest("199 cow hill", CLINTON, far, trace);
    expect(built).toEqual([]);
    expect(items.length).toBeGreaterThan(0);
    expect(trace.lookups).toBeGreaterThan(0);
    expect(trace.lookups).toBeLessThanOrEqual(12 + 16);
  });

  test("an imputed range reads approx. after 2000, and the address search agrees", async () => {
    // Middlesex County 2000 built into a disc tree (as address-search.test does).
    const root = mkdtempSync(join(tmpdir(), "tiger-address-suggest-"));
    afterAll(() => {
      rmSync(root, { recursive: true, force: true });
    });
    const disc = join(root, "disc");
    const b = new TigerDiscBuild({
      year: 2000,
      work: join(root, "work"),
      bucketDeg: 0.1,
      tileDeg: 0.05,
    });
    b.addCounty("09", "007", ctFiles(2000));
    b.endCounties();
    const { classes } = b.buildStreets(disc, ["09"]);
    const blob = (path: string) => new Blob([readFileSync(join(disc, path))]);
    const files: TigerFiles = {
      format: "street",
      year: 2000,
      streets: blob(DISC_PATHS.streets),
      graph: blob(DISC_PATHS.graph),
      lines: blob(DISC_PATHS.lines),
      places: blob(DISC_PATHS.places),
      highways: blob(DISC_PATHS.highways),
      address: { "09": blob(DISC_PATHS.address.replace("{ss}", "09")) },
      classes,
    };
    const src2000 = await openTigerSource(files);
    const shard = await openAddressShard(files.address["09"] as Blob, (id) => src2000.homeTile(id));
    const shards2000 = (st: string) =>
      st === "09" ? Promise.resolve(shard) : Promise.reject(new Error(st));
    const s = source({
      src: src2000,
      shard: shards2000,
      streets: (st) =>
        shards2000(st).then(async (sh) =>
          memoryStreetIndex(await buildStateStreets(src2000, sh, st)),
        ),
    });
    let approx = 0;
    for (const q of ["10 main", "100 main", "20 elm", "15 high", "50 river", "12 spring"]) {
      for (const h of await suggest(q, CLINTON, s)) {
        if (h.house === null) continue;
        const where = h.detail.split(" · ")[0]?.replace(/ \d{5}$/, "") ?? "";
        const a = await searchAddress(src2000, shards2000, "atlas-2000", `${h.label}, ${where}`);
        if (a.kind !== "hits") throw new Error(`${h.label}, ${where}: ${a.kind}`);
        const same = a.hits.find((x) => x.label === h.label && x.detail.startsWith(where));
        expect(same?.detail).toBe(h.detail);
        if (h.detail.endsWith(" · approx.")) approx++;
      }
    }
    expect(approx).toBeGreaterThan(0);
  }, 240_000);

  test("the index read from its ATS1 file suggests exactly what it does in memory", async () => {
    const queries = [
      "199 cow",
      "main st",
      "cow hill, clinton",
      "12 main st, essex",
      "first av",
      "elm",
    ];
    const run = async (file: boolean) => {
      fileBacked = file;
      const s = source();
      const out: string[][] = [];
      for (const q of queries) out.push((await suggest(q, CLINTON, s)).map(row));
      return out;
    };
    const fromFile = await run(true);
    const fromMemory = await run(false);
    fileBacked = true;
    expect(fromFile).toEqual(fromMemory);
    expect(fromFile.flat().length).toBeGreaterThan(20);
  });
});
