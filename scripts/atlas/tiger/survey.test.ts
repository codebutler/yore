import { describe, expect, test } from "bun:test";
import { classify, compareCopies, valueShape } from "./survey.ts";
import type { TigerChain } from "./county.ts";

const chain = (over: Partial<TigerChain> = {}): TigerChain => ({
  tlid: 7,
  cfcc: "A41",
  cls: "local" as TigerChain["cls"],
  primary: null,
  alts: [],
  pts: [
    [0, 0],
    [1, 1],
  ],
  stateL: "10",
  stateR: "24",
  ranges: [],
  skippedRanges: 0,
  ...over,
});

describe("survey", () => {
  test("classes a reader failure by reason and value shape", () => {
    expect(classify("1", 'COUSUBR is not numeric: "\xff\xff\xff\xff\xff"')).toBe(
      'RT1 COUSUBR is not numeric: "…" [all 0xFF]',
    );
    expect(valueShape("")).toBe("blank");
    expect(valueShape("1\xff")).toBe("contains 0xFF");
  });

  test("lists every field two boundary copies disagree in, with the build's verdict", () => {
    const a = chain({ cfcc: "A21" });
    const b = chain({
      cfcc: "A41",
      stateL: "11",
      pts: [
        [0, 0],
        [1, 2],
      ],
    });
    expect(compareCopies(a, b).map((d) => d.kind)).toEqual([
      "cfcc: A21 vs A41, A21 kept [resolved]",
      "pts: same point count, coordinates differ [fails]",
      "stateL: states differ [resolved]",
    ]);
    expect(compareCopies(chain({ cfcc: "A45" }), chain()).map((d) => d.kind)).toEqual([
      "cfcc: A41 vs A45 [fails]",
    ]);
    expect(compareCopies(chain({ cfcc: "P41" }), chain()).map((d) => d.kind)).toEqual([
      "cfcc: P/A prefix only [resolved]",
    ]);
    // A copy filed in the other direction is the same chain.
    const r = chain({
      pts: [
        [1, 1],
        [0, 0],
      ],
      stateL: "24",
      stateR: "10",
    });
    expect(compareCopies(chain(), r)).toEqual([]);
    // The build never sees a pair unless both copies route.
    expect(compareCopies(chain({ cfcc: "A21", cls: null }), chain())[0]?.verdict).toBe(
      "not compared",
    );
  });
});
