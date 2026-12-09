import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { searchAddress } from "../../../apps/atlas/address-search.ts";
import { tigerMeta } from "../../../apps/atlas/editions.ts";
import { tigerFilesOf } from "../../../apps/atlas/tiger-files.ts";
import { openAddressShard } from "../../../apps/atlas/tiger/address3.ts";
import { TILE_DEG, type AddressShard } from "../../../apps/atlas/tiger/format.ts";
import {
  localityCities,
  openTigerSource,
  tigerTowns,
  type TigerSource,
} from "../../../apps/atlas/tiger/plan.ts";
import type { JsonValue } from "../../../sdk/std/json-value.ts";
import { BUCKET_DEG } from "../tiger/buckets.ts";
import { TigerDiscBuild, discMeta } from "../tiger/disc.ts";
import { GhpAssembler, assembleGhp } from "./assemble.ts";
import {
  chainsByZip,
  indexCityRows,
  mapTownKeys,
  postalTowns,
  postalTownsFromIndex,
  readCityTable,
  townLabel,
} from "./ctyst.ts";
import { decodePage, PAGE_BYTES, type GhpItem } from "./ghp.ts";
import { expandSzdd } from "./szdd.ts";

const fixture = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(join(import.meta.dir, "../../../test-fixtures/tiger94", name)));

/** The sample: the table's first 8 rows, then its rows for 06033, 06479, 06489, 06098, DC and 10001. */
const SAMPLE = readCityTable(fixture("GC_CTYST-sample.DB"));

function dcItems(): GhpItem[] {
  const b = fixture("11.GHP");
  const items: GhpItem[] = [];
  for (let p = 0; p * PAGE_BYTES < b.length; p++) {
    const r = decodePage(b.subarray(p * PAGE_BYTES, (p + 1) * PAGE_BYTES), p);
    if (r.ok) items.push(...r.items);
  }
  return items;
}

describe("the city table", () => {
  test("SZDD expands to the table's own bytes", () => {
    // GC_CTYST.DB_'s first 3,014 bytes of data, the header's length cut to
    // the 11,506 bytes they expand to: the table's header and first rows.
    const { bytes, lastChar } = expandSzdd(fixture("GC_CTYST-head.DB_"));
    expect(bytes.length).toBe(11506);
    expect(lastChar).toBe("");
    const sample = fixture("GC_CTYST-sample.DB");
    // The sample is the same table with fewer records: only the count differs.
    expect(bytes.subarray(0, 4)).toEqual(sample.subarray(0, 4));
    expect(bytes.subarray(8, 161 + 8 * 42)).toEqual(sample.subarray(8, 161 + 8 * 42));
  });

  test("a cut SZDD stream fails rather than padding", () => {
    const file = fixture("GC_CTYST-head.DB_");
    expect(() => expandSzdd(file.subarray(0, 500))).toThrow(/ends after/);
    expect(() => expandSzdd(new Uint8Array(20))).toThrow(/not an SZDD file/);
  });

  test("dBASE III rows: ZIP, finance number, state, name", () => {
    expect(SAMPLE.deleted).toBe(0);
    expect(SAMPLE.rows.length).toBe(322);
    expect(SAMPLE.rows[0]).toEqual({
      zip: "36310",
      finance: "010020",
      state: "AL",
      city: "ABBEVILLE",
    });
    // Several names for one ZIP, none marked as the main one.
    expect(SAMPLE.rows.filter((r) => r.zip === "06098").map((r) => r.city)).toEqual([
      "WINCHESTER",
      "WINSTED",
    ]);
    expect(SAMPLE.rows.filter((r) => r.zip === "10001").map((r) => r.city)).toContain(
      "MACYS FINANCE",
    );
  });

  test("a table with other fields is refused", () => {
    const b = fixture("GC_CTYST-sample.DB").slice();
    b[0x20] = 0x58; // ZIP → XIP
    expect(() => readCityTable(b)).toThrow(/fields XIP:5/);
  });

  test("names as shown", () => {
    expect(townLabel("WASHINGTON")).toBe("Washington");
    expect(townLabel("WINSTON-SALEM")).toBe("Winston-Salem");
    expect(townLabel("O'FALLON")).toBe("O'Fallon");
    expect(townLabel("ST. LOUIS")).toBe("St. Louis");
    expect(townLabel("G P O")).toBe("G P O");
  });
});

/** The same-disc place spelling used to distinguish Winsted from Winchester. */
function mapNames(): Set<string> {
  const index = new Uint8Array(0xfe + 73 + 2);
  const geometry = new Uint8Array(256);
  const name = new TextEncoder().encode("Winsted\x04CT\0");
  new DataView(geometry.buffer).setUint32(0xb2, 1, true);
  const record = new DataView(index.buffer, 0xfe);
  record.setUint32(2, 0xd0, true);
  record.setUint16(6, name.length, true);
  geometry.set(name, 0xd0);
  return mapTownKeys(index, geometry);
}

const cityIndex = indexCityRows(SAMPLE.rows);

describe("1994 towns", () => {
  const items = dcItems();
  const a = assembleGhp(items, "11");
  const byZip = chainsByZip(a.assembled.chains);
  const towns = postalTowns("11", "DC", cityIndex, byZip, new Set());

  test("one town per name and office, holding the ZIP codes the disc carries", () => {
    const names = towns.localities.map((l) => l.name);
    expect(names).toContain("Washington");
    const washington = towns.localities.find((l) => l.name === "Washington");
    expect(washington?.code).toBe("105000");
    expect(washington?.zips).toContain("20020");
    // Every ZIP it names is one the DC file carries, and every ZIP the file carries is named.
    expect(washington?.zips?.every((z) => byZip.has(z))).toBe(true);
    expect([...byZip.keys()].every((z) => washington?.zips?.includes(z))).toBe(true);
    expect(towns.zipsWithoutTown).toBe(0);
    expect(washington?.roads).toBe(a.assembled.chains.filter((c) => c.ranges.length).length);

    // Indexed path reproduces the exact same localities.
    const assembler = new GhpAssembler("11");
    for (const it of items) assembler.addPrimary(it);
    for (const it of items) assembler.addAlternate(it);
    const streamed = assembler.stream({ chunkSize: 1000, onChunk: () => {} });
    expect(postalTownsFromIndex("11", "DC", cityIndex, streamed.zipChains, new Set())).toEqual(
      towns,
    );
    // Its point is on a DC street.
    expect(washington?.lon).toBeGreaterThan(-77.12);
    expect(washington?.lon).toBeLessThan(-76.9);
    expect(washington?.lat).toBeGreaterThan(38.8);
    expect(washington?.lat).toBeLessThan(39);
  });

  test("Find and itinerary labels use corroborated or sole names, while address aliases survive", () => {
    const sampleChain = a.assembled.chains.find((c) => c.ranges.length > 0);
    if (!sampleChain) throw new Error("expected an addressed street");
    const zips = new Map([
      ["06098", [sampleChain]],
      ["06479", [sampleChain]],
    ]);
    const names = mapNames();
    expect(names).toEqual(new Set(["CT:WINSTED"]));
    const { localities } = postalTowns("09", "CT", cityIndex, zips, names);
    const places = { localities, counties: {}, zips: {} };
    expect(tigerTowns(places).map((t) => t.name)).toEqual(["Plantsville", "Winsted"]);
    expect(localityCities(places).map((t) => t.name)).toEqual(["Plantsville", "Winsted"]);
    expect(localities.find((l) => l.name === "Winchester")?.zips).toEqual(["06098"]);

    const ties = postalTowns("09", "CT", cityIndex, zips, new Set());
    expect(tigerTowns({ ...places, localities: ties.localities }).map((t) => t.name)).toEqual([
      "Plantsville",
    ]);
  });

  test("the Maryland streets get the DC-filed names for both Andrews ZIPs", () => {
    const sampleChain = a.assembled.chains.find((c) => c.ranges.length > 0);
    if (!sampleChain) throw new Error("expected an addressed street");
    const zips = new Map([
      ["20331", [sampleChain]],
      ["20335", [sampleChain]],
    ]);
    const md = postalTowns("24", "MD", cityIndex, zips, new Set(["MD:ANDREWS AFB"]));
    expect(md.crossStateZips).toEqual(["20331", "20335"]);
    expect(md.zipsWithoutTown).toBe(0);
    expect(md.localities.find((l) => l.name === "Washington")).toMatchObject({
      state: "24",
      zips: ["20331", "20335"],
    });
    expect(md.localities.find((l) => l.name === "Andrews AFB")).toMatchObject({
      state: "24",
      zips: ["20335"],
      postalTown: true,
    });
    expect(
      tigerTowns({ localities: md.localities, counties: {}, zips: {} }).map((l) => l.name),
    ).toEqual(["Andrews AFB"]);
  });

  describe("on a disc", () => {
    let work = "";
    let src: TigerSource;
    let shards: (st: string) => Promise<AddressShard>;

    beforeAll(async () => {
      work = mkdtempSync(join(tmpdir(), "tiger94-towns-"));
      const build = new TigerDiscBuild({
        year: 1994,
        work,
        codes: "ghp",
        bucketDeg: BUCKET_DEG,
        tileDeg: TILE_DEG,
      });
      a.assembled.localities = towns.localities;
      build.addAssembled("11", "000", a.assembled);
      build.endCounties();
      const disc = join(work, "disc");
      const r = build.buildStreets(disc, ["11"]);
      const meta = discMeta({
        format: "street",
        year: 1994,
        volumeLabel: "Atlas Data 1994",
        bbox: build.bbox,
        builtFrom: "test",
        states: ["11"],
        classes: r.classes,
        codes: "ghp",
        routing: false,
      }) as JsonValue;
      const t = tigerMeta(meta);
      if (!t) throw new Error("no tiger meta");
      const files = await tigerFilesOf(t, (p) => new Blob([readFileSync(join(disc, p))]));
      src = await openTigerSource(files);
      const readers = new Map<string, Promise<AddressShard>>();
      shards = (st) => {
        const blob = files.address[st];
        if (!blob) return Promise.reject(new Error(`no shard for ${st}`));
        let p = readers.get(st);
        if (!p) readers.set(st, (p = openAddressShard(blob, (id) => src.homeTile(id))));
        return p;
      };
    });
    afterAll(() => {
      rmSync(work, { recursive: true, force: true });
    });

    test("an address by town, as by ZIP", async () => {
      for (const q of [
        "1325 Naylor Ct, Washington, DC",
        "1325 Naylor Ct, Washington",
        "1325 Naylor Ct 20001",
      ]) {
        const answer = await searchAddress(src, shards, "atlas-1994", q);
        expect(answer.kind).toBe("hits");
        if (answer.kind !== "hits") continue;
        expect(answer.hits[0]?.label).toBe("1325 Naylor Ct NW");
        expect(answer.hits[0]?.detail).toStartWith("Washington, DC 20001");
      }
    });

    test("a town the ZIP is not filed under finds nothing", async () => {
      const answer = await searchAddress(src, shards, "atlas-1994", "1325 Naylor Ct, Pentagon, DC");
      expect(answer.kind === "hits" ? answer.hits : []).toEqual([]);
    });

    test("a ZIP filed under several names: each finds it, a bare ZIP names no town", async () => {
      // 20336 is Washington, Bolling A F B and Bolling AFB.
      const at = async (q: string): Promise<string[]> => {
        const answer = await searchAddress(src, shards, "atlas-1994", q);
        return answer.kind === "hits" ? answer.hits.map((h) => h.detail) : [];
      };
      expect(await at("150 16th St NW, Bolling AFB, DC")).toEqual(["Bolling AFB, DC 20336"]);
      expect(await at("150 16th St NW, Bolling A F B, DC")).toEqual(["Bolling AFB, DC 20336"]);
      expect(await at("150 16th St NW, Washington, DC")).toEqual(["Washington, DC 20336"]);
      expect(await at("150 16th St NW 20336")).toEqual(["DC 20336"]);
      // A ZIP with one name is shown under it.
      expect(await at("1325 Naylor Ct NW 20001")).toEqual(["Washington, DC 20001"]);
    });
  });
});
