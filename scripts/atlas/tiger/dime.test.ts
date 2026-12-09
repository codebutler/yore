// The 1980 GBF/DIME build: the strict reader (dime-reader.ts) against its
// transcribed dictionary and the committed Abilene clip, the manifest
// (dime-source.ts), the datum rule and the assembly (dime-assemble.ts), and
// the disc the clip builds (disc.ts `codes: "dime"`), held to its pin and
// searched for addresses as the routing worker searches them.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { searchAddress } from "../../../apps/atlas/address-search.ts";
import { haversineMeters } from "../../../apps/atlas/network.ts";
import { tigerMeta } from "../../../apps/atlas/editions.ts";
import { tigerFilesOf } from "../../../apps/atlas/tiger-files.ts";
import { openAddressShard } from "../../../apps/atlas/tiger/address3.ts";
import { drawClass, isDimeCode } from "../../../apps/atlas/tiger/classes.ts";
import type { AddressShard } from "../../../apps/atlas/tiger/format.ts";
import { openTigerSource, type TigerSource } from "../../../apps/atlas/tiger/plan.ts";
import type { JsonValue } from "../../../sdk/std/json-value.ts";
import { BUCKET_DEG } from "./buckets.ts";
import { TigerDiscBuild, discMeta } from "./disc.ts";
import { nad27ToNad83, oldHawaiianToNad83 } from "./datum.ts";
import { DIME_CODE, assembleDime, dimeDrawCode, dimeNodeToNad83 } from "./dime-assemble.ts";
import { stitchOverview, stitchOverviewOrdered } from "./dime-overview.ts";
import { openLines, type LinesReader } from "../../../apps/atlas/tiger/lines.ts";
import {
  checkDigit,
  DIME_LINE,
  DimeFormatError,
  dimeDictionary,
  readDimeFile,
  type DimeRecord,
} from "./dime-reader.ts";
import { parseDimeManifest } from "./dime-source.ts";
import { TILE_DEG } from "../../../apps/atlas/tiger/format.ts";

const FIXTURE = join(import.meta.dir, "../../../test-fixtures/dime/ICPSR_08378");
const PIN = join(import.meta.dir, "../../../test-fixtures/tiger/pins/atlas-1980-abilene.json");
const clip = gunzipSync(readFileSync(join(FIXTURE, "DS0001/08378-0001-Data.txt.gz"))).toString(
  "latin1",
);
const manifest = parseDimeManifest(readFileSync(join(FIXTURE, "08378-manifest.txt"), "utf8"));
const lines = clip.split("\n").slice(0, -1);
/** A clip record line (1-based, the header is line 1). */
const line = (n: number): string => lines[n - 1] ?? "";
/** `s` with columns `from`.. (1-based) replaced by `text`. */
const put = (s: string, from: number, text: string): string =>
  s.slice(0, from - 1) + text + s.slice(from - 1 + text.length);
const file = (...recs: string[]): string => recs.join("\n") + "\n";

describe("the dictionary", () => {
  test("its fields tile columns 1-299, as the codebook prints them", () => {
    const d = dimeDictionary();
    expect(d.length).toBe(299);
    expect(d.fields[0]).toMatchObject({ name: "STPREDIR", begin: 1, size: 2, page: 42 });
    expect(d.fields.find((f) => f.name === "FROMLAT")).toMatchObject({ begin: 205, size: 6 });
    expect(d.fields.find((f) => f.name === "RGTADD4")).toMatchObject({ begin: 289, size: 10 });
    expect(d.fields.at(-1)).toMatchObject({ name: "FILL8", begin: 299, size: 1 });
    expect(Object.keys(d.nonStreetCodes).sort()).toEqual([" ", "1", "2", "3", "4", "9", "W"]);
    expect(d.streetTypes["AV"]).toBe("Avenue or Avenida");
    expect(d.streetTypes["LA"]).toBe("Lane");
  });

  test("Appendix G's check digit, on its own worked example and the clip's records", () => {
    expect(checkDigit("164004517" + "6")).toBe(7);
    expect(checkDigit("0040000001")).toBe(4);
    expect(checkDigit("0040000002")).toBe(2);
  });
});

describe("the reader", () => {
  const read = readDimeFile(clip, "0040", "clip");

  test("the clip: one header, every record, quirks counted", () => {
    expect(lines.every((l) => l.length === DIME_LINE)).toBe(true);
    expect(read.headers).toEqual([{ line: 1, text: "00400040031384" }]);
    expect(read.records).toHaveLength(1298);
    expect(read.quirks).toEqual({
      "XX header record (undocumented)": 1,
      "FILL7 not blank": 1298,
      "coordinates blank": 5,
    });
  });

  test("a record as filed: names trimmed, ranges raw, coordinates west negative", () => {
    const r = read.records.find((x) => x.rin === 400000022);
    expect(r).toMatchObject({
      fileCode: "0040",
      smsa: "0040",
      dirp: "N",
      name: "1ST",
      type: "ST",
      dirs: "",
      nonStreet: " ",
      left: { low: "701", high: "799" },
      right: { low: "700", high: "798" },
      expanded: false,
      zipL: "79601",
      zipR: "79601",
      placeL: "0015",
      stateL: "48",
      countyL: "441",
      from: [-99729600, 32449000],
      to: [-99730100, 32449000],
    });
  });

  const fails = (text: string, reason: RegExp): void => {
    let err: unknown;
    try {
      readDimeFile(text, "0040", "t");
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(DimeFormatError);
    expect((err as DimeFormatError).reason).toMatch(reason);
  };

  test("strict: length, record number, file code, coordinates", () => {
    fails(file(line(2) + " "), /301 characters/);
    fails(file(put(line(2), 85, "00A001")), /not digits/);
    fails(file(put(line(2), 81, "0041")), /file code 0041/);
    fails(file(put(line(2), 205, "3242X1")), /FROMLAT/);
    fails(file(put(line(2), 205, "800000")), /outside the country/);
  });

  test("read past and counted: header after segments, wrong check digit, zero or blank nodes, a second filing", () => {
    const r = readDimeFile(
      file(
        line(2),
        line(1),
        put(line(3), 91, "9"),
        put(line(4), 205, "     0"),
        put(line(5), 218, "      "),
        line(5),
        put(line(6), 29, "7"),
        " ".repeat(300),
      ),
      "0040",
      "t",
    );
    expect(r.quirks).toMatchObject({
      "XX header record (undocumented)": 1,
      "check digit not Appendix G's": 1,
      "coordinate zero": 1,
      "coordinates partly blank": 1,
      "record number filed twice (the second left out)": 1,
      'NONSTCO "7" (undocumented)': 1,
      "blank record": 1,
    });
    expect(r.records).toHaveLength(5);
    expect(r.records[2]?.from).toBeNull();
    expect(r.records[3]?.to).toBeNull();
  });

  test("X-filled addresses read the expanded fields, side by side", () => {
    const x = put(put(line(2), 69, "XXXXXXXXXXXX"), 279, "   1000700   1000798");
    const r = readDimeFile(file(x), "0040", "t").records[0];
    expect(r).toMatchObject({
      expanded: true,
      left: { low: "701", high: "799" },
      right: { low: "1000700", high: "1000798" },
    });
    const ignored = readDimeFile(file(put(line(2), 259, "01A00560A0")), "0040", "t");
    expect(ignored.quirks["259-298 filled without X-filled addresses"]).toBe(1);
    expect(ignored.records[0]?.left).toEqual({ low: "701", high: "799" });
  });

  test("right-justified, blank-filled longitudes read the same as zero-filled ones", () => {
    const r = readDimeFile(file(put(line(2), 211, " 997296")), "0040", "t").records[0];
    expect(r?.from).toEqual([-99729600, 32449000]);
  });
});

describe("the manifest", () => {
  test("the fixture's one dataset", () => {
    expect(manifest).toEqual([
      {
        ds: "DS0001",
        title: "Abilene, TX",
        cities: "Abilene",
        kind: "SMSA",
        code: "0040",
        file: "08378-0001-Data.txt",
        records: 1299,
        md5: "11e0efba2f4a61c8aacd9163fb8a674b",
      },
    ]);
  });

  test("ICPSR's irregular lines: missing codes, misspelled tags, odd titles", () => {
    const row = (n: string) =>
      `    08378-${n}-Data.txt                 300     8,274     unknown 1995-09-26  ${"0".repeat(32)}`;
    const m = parseDimeManifest(
      [
        "DS0164 Muskegon-Norton Shores-Muskegon Heights, MI [SMSA]: GBF/DIME Code",
        row("0164"),
        "DS0178 Northeast Pennsylvania [SMSA]: GBF/DIME Code 5745",
        row("0178"),
        "DS0209 Richmond, VA [SMSA]: GBG/DIME Code 6760",
        row("0209"),
        "DS0253 Texarkana, TX-Texarkana, AR [SMSA]: GBF/DIME Code 8360",
        row("0253"),
        "DS0124 Lafayette, West Lafayette, IN [SMSA]: GBF/DIME Code 3920",
        row("0124"),
        "DS0377 Casper, WY [MSA]: GBF/DIME Code 0470",
        row("0377"),
      ].join("\n"),
    );
    expect(m.map((d) => [d.ds, d.cities, d.code, d.kind])).toEqual([
      ["DS0164", "Muskegon-Norton Shores-Muskegon Heights", null, "SMSA"],
      ["DS0178", "Northeast Pennsylvania", "5745", "SMSA"],
      ["DS0209", "Richmond", "6760", "SMSA"],
      ["DS0253", "Texarkana-Texarkana", "8360", "SMSA"],
      ["DS0124", "Lafayette, West Lafayette", "3920", "SMSA"],
      ["DS0377", "Casper", "0470", "MSA"],
    ]);
  });
});

describe("the datum", () => {
  test("NAD27 through NADCON's CONUS grid; Honolulu's Old Hawaiian; nowhere else", () => {
    const abilene: [number, number] = [-99729600, 32449000];
    expect(dimeNodeToNad83(abilene)).toEqual(nad27ToNad83(abilene[0], abilene[1]));
    expect(dimeNodeToNad83(abilene)).not.toEqual(abilene);
    const honolulu: [number, number] = [-157814700, 21290500];
    expect(dimeNodeToNad83(honolulu)).toEqual(oldHawaiianToNad83(honolulu[0], honolulu[1]));
    // San Juan's file has no coordinates; a Puerto Rico node would be in no grid.
    expect(() => dimeNodeToNad83([-66060000, 18450000])).toThrow(/outside every NADCON grid/);
  });
});

describe("the assembly", () => {
  const dataset = manifest[0];
  if (!dataset) throw new Error("no dataset");
  const a = assembleDime(readDimeFile(clip, "0040", "clip"), dataset, "0040");

  test("streets only, one group for Texas, the SMSA as its town", () => {
    expect(a.byCode).toEqual({ street: 1235, "1": 24, "2": 21, "3": 18 });
    expect(a.streets).toBe(1235);
    expect(a.groups).toHaveLength(1);
    const g = a.groups[0];
    expect(g?.state).toBe("48");
    expect(g?.slot).toBe("0040");
    expect(g?.assembled.localities).toEqual([
      expect.objectContaining({
        kind: "place",
        state: "48",
        code: "0040",
        name: "Abilene",
        roads: 1235,
      }),
    ]);
  });

  test("a street: its RIN, code DIME, no class, addressed, type spelled out, ranges low to high", () => {
    const c = a.groups[0]?.assembled.chains.find((x) => x.tlid === 400000022);
    expect(c).toMatchObject({
      cfcc: DIME_CODE,
      cls: null,
      addressed: true,
      primary: { dirp: "N", name: "1ST", type: "STREET", dirs: "" },
      alts: [],
      stateL: "48",
      stateR: "48",
      ranges: [
        { side: "L", from: 701, to: 799, imputed: false, zip: "79601", place: "0040", cousub: "" },
        { side: "R", from: 700, to: 798, imputed: false, zip: "79601", place: "0040", cousub: "" },
      ],
    });
    expect(c?.pts).toEqual([
      dimeNodeToNad83([-99729600, 32449000]),
      dimeNodeToNad83([-99730100, 32449000]),
    ]);
    expect(drawClass(null, DIME_CODE)).toBe("L");
  });
});

describe("the overview's draw codes and stitching", () => {
  const rec = (name: string, type: string, dirp = ""): DimeRecord => {
    const r = readDimeFile(clip, "0040", "clip").records[0];
    if (!r) throw new Error("no record");
    return { ...r, dirp, name, type, dirs: "" };
  };

  test("from a street's route and type, as DIME files them", () => {
    expect(dimeDrawCode(rec("I 20", ""), "48")).toBe("DIME-P");
    expect(dimeDrawCode(rec("CROSSTOWN", "FRWY"), "48")).toBe("DIME-P");
    expect(dimeDrawCode(rec("US HWY 83", ""), "48")).toBe("DIME-S");
    expect(dimeDrawCode(rec("MERRITT", "PKWY"), "09")).toBe("DIME-S");
    expect(dimeDrawCode(rec("STATE HWY 320", ""), "48")).toBe("DIME-A");
    expect(dimeDrawCode(rec("SUNSET", "BLVD"), "06")).toBe("DIME-A");
    expect(dimeDrawCode(rec("I 20 N SERVICE", "RD"), "48")).toBe(DIME_CODE);
    expect(dimeDrawCode(rec("I 20", "RAMP"), "48")).toBe(DIME_CODE);
    expect(dimeDrawCode(rec("17TH", "ST", "S"), "48")).toBe(DIME_CODE);
    expect(["DIME-P", "DIME-S", "DIME-A", DIME_CODE].map((c) => drawClass(null, c))).toEqual([
      "P",
      "S",
      "A",
      "L",
    ]);
  });

  test("a street's blocks join where exactly two meet; a junction or another key ends a line", () => {
    const seg = (key: string, a: [number, number], b: [number, number]) => ({
      key,
      cls: "S" as const,
      pts: [a, b],
    });
    const lines = stitchOverview([
      seg("k", [0, 0], [10, 0]),
      seg("k", [20, 0], [10, 0]), // filed backwards
      seg("k", [20, 0], [30, 0]),
      seg("j", [30, 0], [40, 0]), // another street
      seg("k", [50, 0], [60, 0]), // a gap
      seg("t", [0, 0], [0, 10]),
      seg("t", [0, 10], [0, 20]),
      seg("t", [0, 10], [10, 10]), // three meet at (0, 10)
    ]);
    expect(lines.map((l) => l.pts)).toEqual([
      [
        [0, 0],
        [10, 0],
        [20, 0],
        [30, 0],
      ],
      [
        [30, 0],
        [40, 0],
      ],
      [
        [50, 0],
        [60, 0],
      ],
      [
        [0, 0],
        [0, 10],
      ],
      [
        [0, 10],
        [0, 20],
      ],
      [
        [0, 10],
        [10, 10],
      ],
    ]);
  });

  test("sharded stitchOverviewOrdered matches stitchOverview order and geometry", () => {
    const segs = [
      {
        key: "k",
        cls: "S" as const,
        pts: [
          [0, 0],
          [10, 0],
        ] as [number, number][],
      },
      {
        key: "j",
        cls: "P" as const,
        pts: [
          [30, 0],
          [40, 0],
        ] as [number, number][],
      },
      {
        key: "k",
        cls: "S" as const,
        pts: [
          [20, 0],
          [10, 0],
        ] as [number, number][],
      },
      {
        key: "m",
        cls: "A" as const,
        pts: [
          [0, 10],
          [0, 20],
        ] as [number, number][],
      },
      {
        key: "j",
        cls: "P" as const,
        pts: [
          [40, 0],
          [50, 0],
        ] as [number, number][],
      },
    ];
    const direct = stitchOverview(segs);
    const byKey = new Map<string, ((typeof segs)[number] & { seq: number })[]>();
    segs.forEach((s, seq) => {
      const list = byKey.get(s.key);
      if (list) list.push({ ...s, seq });
      else byKey.set(s.key, [{ ...s, seq }]);
    });
    const merged = [...byKey.values()]
      .flatMap((group) => stitchOverviewOrdered(group))
      .sort((a, b) => a.first - b.first)
      .map((o) => o.line);
    expect(merged).toEqual(direct);
  });
});

describe("the disc the clip builds", () => {
  let work = "";
  let src: TigerSource;
  let shards: (st: string) => Promise<AddressShard>;
  let parts: Record<string, number> = {};
  let counts: Record<string, unknown> = {};
  let lines: LinesReader;

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), "dime-test-"));
    const dataset = manifest[0];
    if (!dataset) throw new Error("no dataset");
    const build = new TigerDiscBuild({
      year: 1980,
      work,
      codes: "dime",
      bucketDeg: BUCKET_DEG,
      tileDeg: TILE_DEG,
    });
    const a = assembleDime(readDimeFile(clip, "0040", "clip"), dataset, "0040");
    for (const g of a.groups) build.addAssembled(g.state, g.slot, g.assembled);
    build.endCounties();
    const disc = join(work, "disc");
    const r = build.buildStreets(disc, ["48"]);
    parts = r.parts;
    counts = {
      streetTiles: r.pass.tiles,
      drawnOnlyChains: r.pass.drawnOnly,
      addressEntries: r.addressEntries,
    };
    const meta = discMeta({
      format: "street",
      year: 1980,
      volumeLabel: "Atlas Data 1980",
      bbox: build.bbox,
      builtFrom: "test",
      states: ["48"],
      classes: r.classes,
      codes: "dime",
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
    // No routing: no graph, only the overview lines.
    expect(() => statSync(join(disc, "routing/graph.bin"))).toThrow();
    expect((meta as { routing?: number }).routing).toBeUndefined();
    expect(t).toMatchObject({
      format: "street",
      year: 1980,
      graph: null,
      lines: "/routing/lines.bin",
    });
    expect(r.classes.every(([code, cls]) => cls === null && isDimeCode(code))).toBe(true);
    lines = await openLines(files.lines ?? new Blob());
  });
  afterAll(() => {
    rmSync(work, { recursive: true, force: true });
  });

  test("holds to its pin (parts and counts)", () => {
    const pin = JSON.parse(readFileSync(PIN, "utf8")) as {
      parts: Record<string, number>;
      counts: { streetTiles: number; drawnOnlyChains: number; addressEntries: unknown };
    };
    expect(parts).toEqual(pin.parts);
    expect(counts).toEqual({
      streetTiles: pin.counts.streetTiles,
      drawnOnlyChains: pin.counts.drawnOnlyChains,
      addressEntries: pin.counts.addressEntries,
    });
  });

  test("the overview draws the major streets from z4, never a plain one", async () => {
    const box: [number, number, number, number] = [-99800000, 32400000, -99650000, 32500000];
    const all = await lines.inBox(box, 1, ["P", "S", "A", "L", "O"]);
    const by = Object.fromEntries(all.map((b) => [b.cls, b.starts.length - 1]));
    // Central Abilene has US 83/277 and state routes, no Interstate (I-20 runs north of the clip).
    expect(Object.keys(by).sort()).toEqual(["A", "S"]);
    // Stitched: far fewer lines than the clip's major street segments.
    const dataset = manifest[0];
    if (!dataset) throw new Error("no dataset");
    const chains =
      assembleDime(readDimeFile(clip, "0040", "clip"), dataset, "0040").groups[0]?.assembled
        .chains ?? [];
    const majors = chains.filter((c) => c.cfcc !== DIME_CODE).length;
    expect(majors).toBeGreaterThan(0);
    expect((by.P ?? 0) + (by.S ?? 0) + (by.A ?? 0)).toBeLessThan(majors / 3);
  });

  test("opens with an empty graph and Find's town", () => {
    expect(src.graph.edgeA.length).toBe(0);
    expect(src.highways).toEqual([]);
    expect(src.places.localities.map((l) => l.name)).toEqual(["Abilene"]);
    expect(src.places.zips["79601"]).toBe("48");
  });

  test("an address by the area's name, and by ZIP code", async () => {
    for (const q of ["750 N 1st St, Abilene, TX", "750 N 1st St 79601"]) {
      const answer = await searchAddress(src, shards, "atlas-1980", q);
      expect(answer.kind).toBe("hits");
      if (answer.kind !== "hits") continue;
      const hit = answer.hits[0];
      expect(hit?.label).toBe("750 N 1st St");
      expect(hit?.detail).toStartWith(q.includes("Abilene") ? "Abilene, TX 79601" : "Abilene, TX");
      // Halfway along the block 701–799, between its nodes shifted to NAD83
      // (set to the street's side, as every address is).
      const [a, b] = [
        dimeNodeToNad83([-99729600, 32449000]),
        dimeNodeToNad83([-99730100, 32449000]),
      ];
      const meters = haversineMeters(
        hit?.lon ?? 0,
        hit?.lat ?? 0,
        (a[0] + b[0]) / 2e6,
        (a[1] + b[1]) / 2e6,
      );
      expect(meters).toBeLessThan(20);
    }
  });

  test("a city inside the area that is not its name is not a town", async () => {
    expect((await searchAddress(src, shards, "atlas-1980", "750 N 1st St, Tye, TX")).kind).toBe(
      "notFound",
    );
  });
});
