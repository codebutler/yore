import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { GhpAssembler, assembleGhp, ghpDrawCode, ghpToNad83 } from "./assemble.ts";
import { decodePage, PAGE_BYTES, type GhpItem } from "./ghp.ts";

const item = (o: Partial<GhpItem> & Pick<GhpItem, "pts">): GhpItem => ({
  zip: 6413,
  page: 3,
  item: 0,
  name: "Main",
  type: 50, // St
  dirp: -1,
  dirs: -1,
  cls: 0,
  ranges: [],
  ...o,
});

// Clinton, CT, 1e-4 degree, x positive west.
const A: [number, number] = [725200, 412790];
const B: [number, number] = [725190, 412800];
const C: [number, number] = [725180, 412810];

describe("assembleGhp", () => {
  test("a chain filed in each side's ZIP page becomes one chain with both sides", () => {
    const a = assembleGhp(
      [
        item({ zip: 6413, pts: [A, B], ranges: [{ side: "L", from: 1, to: 99 }] }),
        // The other ZIP's copy runs the other way: its left is the chain's right.
        item({ zip: 6498, item: 1, pts: [B, A], ranges: [{ side: "L", from: 98, to: 2 }] }),
      ],
      "09",
    );
    expect(a.chains).toBe(1);
    expect(a.copiesMerged).toBe(1);
    const c = a.assembled.chains[0];
    expect(c?.ranges).toEqual([
      { side: "L", from: 1, to: 99, imputed: false, zip: "06413", place: "", cousub: "" },
      { side: "R", from: 2, to: 98, imputed: false, zip: "06498", place: "", cousub: "" },
    ]);
    expect(c?.primary).toEqual({ dirp: "", name: "Main", type: "St", dirs: "" });
    expect(c?.addressed).toBe(true);
    expect(c?.cls).toBeNull();
    expect(c?.cfcc).toBe("GHP");
  });

  test("further names join their chain; railroads are counted and left out", () => {
    const a = assembleGhp(
      [
        item({ cls: 1, name: "Boston Post", type: 42, pts: [A, B, C] }),
        item({ cls: 5, item: 1, name: "US Hwy 1", type: 0, pts: [C, B, A] }),
        item({ cls: 4, item: 2, name: "Old Post", type: 42, pts: [A, B, C] }),
        item({ cls: 3, item: 3, name: "Amtrak", type: 0, pts: [B, C] }),
      ],
      "09",
    );
    expect(a.chains).toBe(1);
    expect(a.railroads).toBe(1);
    expect(a.alternates).toBe(2);
    const c = a.assembled.chains[0];
    expect(c?.primary?.name).toBe("Boston Post");
    expect(c?.alts.map((f) => f.name)).toEqual(["US Hwy 1", "Old Post"]);
    expect(c?.cfcc).toBe("GHP-S");
    expect(a.items).toEqual({ Highways: 1, "Route names": 1, Alt_Roads: 1, Railroads: 1 });
  });

  test("a further name with no chain under it stands as a chain of its own", () => {
    const a = assembleGhp([item({ cls: 5, name: "State Hwy 286", type: 0, pts: [A, B] })], "13");
    expect(a.standalone).toBe(1);
    expect(a.assembled.chains[0]?.primary?.name).toBe("State Hwy 286");
    expect(a.assembled.chains[0]?.cfcc).toBe("GHP-A");
  });

  test("the chain id is the first copy's place in the file", () => {
    const a = assembleGhp([item({ page: 7, item: 33, pts: [A, B] })], "09");
    expect(a.assembled.chains[0]?.tlid).toBe(9 * 2 ** 24 + 7 * 2048 + 33);
  });
});

describe("ghpDrawCode", () => {
  const f = (name: string) => ({ dirp: "", name, type: "", dirs: "" });
  test("layer first, then the numbered routes a chain is filed under", () => {
    expect(ghpDrawCode(2, [f("I- 95")], "09")).toBe("GHP-P");
    expect(ghpDrawCode(2, [f("Merritt Pkwy")], "09")).toBe("GHP-P");
    expect(ghpDrawCode(1, [f("Main St")], "09")).toBe("GHP-S");
    expect(ghpDrawCode(0, [f("Main St"), f("US Hwy 1")], "09")).toBe("GHP-S");
    expect(ghpDrawCode(0, [f("Main St"), f("State Hwy 81")], "09")).toBe("GHP-A");
    expect(ghpDrawCode(0, [f("Main St")], "09")).toBe("GHP");
    expect(ghpDrawCode(0, [], "09")).toBe("GHP");
  });
});

describe("ghpToNad83", () => {
  test("the lower 48 are NAD27, shifted with NADCON (about 40 m in Connecticut)", () => {
    const [lon, lat] = ghpToNad83(A);
    expect(Math.abs(lon - -72520000)).toBeGreaterThan(10);
    expect(Math.abs(lon - -72520000)).toBeLessThan(1000);
    expect(Math.abs(lat - 41279000)).toBeLessThan(100);
  });
  test("Hawaii is drawn as filed (measured on NAD83 already)", () => {
    expect(ghpToNad83([1578580, 213060])).toEqual([-157858000, 21306000]);
  });
  test("a point no grid covers fails", () => {
    expect(() => ghpToNad83([0, 0])).toThrow(/outside every NADCON grid/);
  });
  test("a chain with a vertex out of the country is left out and listed", () => {
    // Alabama's page 938 item 54 as filed (the engine reads it the same way).
    const a = assembleGhp(
      [
        item({
          page: 938,
          item: 54,
          pts: [
            [881160, 314384],
            [11299941, 4030112],
          ],
        }),
        item({ item: 1, pts: [A, B] }),
      ],
      "01",
    );
    expect(a.chains).toBe(1);
    expect(a.offGrid).toEqual([{ page: 938, item: 54, vertex: [11299941, 4030112] }]);
  });
});

test("DC assembles: copies merge, no further name is left without its chain", () => {
  const b = new Uint8Array(
    readFileSync(new URL("../../../test-fixtures/tiger94/11.GHP", import.meta.url)),
  );
  const items: GhpItem[] = [];
  for (let p = 0; p * PAGE_BYTES < b.length; p++) {
    const r = decodePage(b.subarray(p * PAGE_BYTES, (p + 1) * PAGE_BYTES), p);
    if (r.ok) items.push(...r.items);
  }
  const a = assembleGhp(items, "11");
  expect(a.chains + a.collapsed + a.offGrid.length + a.copiesMerged + a.alternates).toBe(
    items.length - (a.items.Railroads ?? 0),
  );
  expect(a.collapsed).toBe(13); // 14 items, one a ZIP copy of another
  expect(a.assembled.chains.every((c) => c.pts.length >= 2)).toBe(true);
  expect(a.byCode["GHP-P"]).toBeGreaterThan(0);

  // Streaming in small chunks matches single-batch assembleGhp identically.
  const assembler = new GhpAssembler("11");
  for (let p = 0; p * PAGE_BYTES < b.length; p++) {
    const r = decodePage(b.subarray(p * PAGE_BYTES, (p + 1) * PAGE_BYTES), p);
    if (r.ok) for (const it of r.items) assembler.addPrimary(it);
  }
  for (let p = 0; p * PAGE_BYTES < b.length; p++) {
    const r = decodePage(b.subarray(p * PAGE_BYTES, (p + 1) * PAGE_BYTES), p);
    if (r.ok) for (const it of r.items) assembler.addAlternate(it);
  }
  const streamedChains = [];
  const s = assembler.stream({
    chunkSize: 500,
    onChunk: (chunk) => {
      for (const c of chunk.chains) streamedChains.push(c);
    },
  });
  expect(streamedChains).toEqual(a.assembled.chains);
  expect(s.totalItems).toBe(items.length);
  expect(s.items).toEqual(a.items);
  expect(s.byCode).toEqual(a.byCode);
  expect(s.copiesMerged).toBe(a.copiesMerged);
  expect(s.alternates).toBe(a.alternates);
  expect(s.collapsed).toBe(a.collapsed);
});
