import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TILE_DEG } from "../../../apps/atlas/tiger/format.ts";
import { BUCKET_DEG } from "../tiger/buckets.ts";
import { TigerDiscBuild } from "../tiger/disc.ts";
import { MadError } from "./mad.ts";
import { expediaRoadCode, labelFeature, rangeAt, streetWriter } from "./expedia.ts";

describe("Expedia 98 road categories", () => {
  // The 21 road categories Expedia Streets 98's GeoObjGrid names (spec § 5.5).
  const table: [string, string][] = [
    ["US Interstates of the World", "EXP-P"],
    ["US Interstate 3 Digit", "EXP-P"],
    ["US Turnpikes", "EXP-P"],
    ["US Other - primary road with limited access", "EXP-P"],
    ["US State Highway - primary road with limited access", "EXP-P"],
    ["US highway - primary road with limited access", "EXP-P"],
    ["US County Road - primary road with limited access", "EXP-P"],
    ["US Other - primary road without limited access", "EXP-S"],
    ["US State Highway - primary road without limited access", "EXP-S"],
    ["US Highway - primary road without limited access", "EXP-S"],
    ["US County road - primary road without limited access", "EXP-S"],
    ["US Other - major road", "EXP-A"],
    ["US State Highway - major road", "EXP-A"],
    ["US Highway - major road", "EXP-A"],
    ["US County Road - major road", "EXP-A"],
    ["US Other - minor road", "EXP"],
    ["US State Highway - minor road", "EXP"],
    ["US Highway - minor road", "EXP"],
    ["US County Road - minor road", "EXP"],
    ["US Minor Local Roads of the World", "EXP"],
    ["US Other Roads of the World", "EXP"],
  ];
  test("each category's draw code", () => {
    for (const [name, code] of table)
      expect(expediaRoadCode(`{RESERVED}Anonymous Road - ${name}`)).toBe(code);
  });
  test("a name that is no road, or a category the table does not know, throws", () => {
    expect(() => expediaRoadCode("{RESERVED}Anonymous World Rivers")).toThrow(MadError);
    expect(() => expediaRoadCode("{RESERVED}Anonymous Road - US Bike Paths")).toThrow(MadError);
  });
  test("a label's words: prefix nibble, type byte, suffix nibble", () => {
    const words = ["", "N", "NE", "E", "SE", "S", "SW", "W", "NW", "", "Aly", "Ave"];
    expect(labelFeature(words, { text: "Main", a: 11, b: 0x10 })).toEqual({
      dirp: "N",
      name: "Main",
      type: "Ave",
      dirs: "",
    });
  });
});

describe("a piece cut from an address run", () => {
  test("its numbers: interpolated, rounded, the side's parity kept", () => {
    expect(rangeAt(100, 198, 0)).toBe(100);
    expect(rangeAt(100, 198, 1)).toBe(198);
    // 149 is on the other side: one down, to 148.
    expect(rangeAt(100, 198, 0.5)).toBe(148);
    // 101 + 98 × 0.3 = 130.4: rounded to 130, then onto the odd side.
    expect(rangeAt(101, 199, 0.3) % 2).toBe(1);
    expect(rangeAt(198, 100, 0.25)).toBe(174);
    // Ends of mixed parity: plain rounding, never below the range.
    expect(rangeAt(1, 0, 1)).toBe(0);
    expect(rangeAt(0, 7, 0.5)).toBe(4);
  });
});

describe("streetWriter overview ordering under global maxPending", () => {
  test("partial flushes with setOverviewBatchRank match unbounded batch bytes identically", () => {
    // Three states mapped by longitude band so interleaved segments trigger partial flushes across states.
    const counties = {
      stateAt: (lon: number) => (lon < -80 ? "17" : lon < -73 ? "36" : "09"),
    };
    const work = mkdtempSync(join(tmpdir(), "expedia-pending-"));
    try {
      const feed = (opts: { batch: number; maxPending?: number }) => {
        const disc = join(work, opts.maxPending === undefined ? "unbounded" : "bounded");
        const build = new TigerDiscBuild({
          year: 1997,
          work: join(work, opts.maxPending === undefined ? "w-u" : "w-b"),
          codes: "expedia",
          bucketDeg: BUCKET_DEG,
          tileDeg: TILE_DEG,
        });
        const w = streetWriter(
          counties,
          (b) => {
            build.addAssembled(b.state, b.slot, b.assembled, b.overviewBaseSeq);
          },
          {
            batch: opts.batch,
            ...(opts.maxPending !== undefined
              ? {
                  maxPending: opts.maxPending,
                  onOverviewOrder: ({ batchSize, rank }) => {
                    build.setOverviewBatchRank(rank, batchSize);
                  },
                }
              : {}),
          },
          ["", "Town"],
        );
        const feedSeg = (lonBase: number, idx: number, named = `Route ${String(idx % 2)}`) => {
          w.part(
            [
              [Math.round(lonBase * 1e6) + idx * 100, 41_500_000],
              [Math.round(lonBase * 1e6) + idx * 100 + 80, 41_500_000],
            ],
            idx % 3 === 0 ? "EXP-P" : "EXP-S",
            "US Highway",
            { dirp: "", name: named, type: "", dirs: "" },
            [],
          );
        };
        // Interleave across states: 17 finishes a full batch while 09 and 36 get partially flushed and left trailing.
        for (let i = 0; i < 9; i++) {
          feedSeg(-72, i, "I-95");
          if (i < 5) feedSeg(-75, i, "I-87");
          feedSeg(-88, i * 2, "I-90");
          feedSeg(-88, i * 2 + 1, "I-90");
        }
        w.finish();
        build.endCounties();
        build.buildStreets(disc, ["09", "17", "36"]);
        return {
          lines: readFileSync(join(disc, "routing/lines.bin")),
          streets: readFileSync(join(disc, "streets.bin")),
        };
      };
      const unbounded = feed({ batch: 5 });
      const bounded = feed({ batch: 5, maxPending: 4 });
      expect(bounded.lines.equals(unbounded.lines)).toBe(true);
      expect(bounded.streets.equals(unbounded.streets)).toBe(true);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
