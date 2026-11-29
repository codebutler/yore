import { describe, expect, test } from "bun:test";
import { CD_BYTES } from "./disc.ts";
import { DP_LADDER, ladderFrom, nextLadderStep } from "./dp-ladder.ts";

describe("the DP ladder", () => {
  test("nothing built: build at 4 m", () => {
    expect(DP_LADDER).toEqual([4, 8]);
    expect(nextLadderStep([])).toEqual({ kind: "build", dpMeters: 4 });
  });

  test("4 m fits: ship it (2020: 1,179,648 bytes under)", () => {
    expect(nextLadderStep([{ dpMeters: 4, isoBytes: 680_394_752 }])).toEqual({
      kind: "ship",
      dpMeters: 4,
      isoBytes: 680_394_752,
    });
    expect(nextLadderStep([{ dpMeters: 4, isoBytes: CD_BYTES }]).kind).toBe("ship");
  });

  test("4 m over, 8 m fits: build 8 m, then ship it (2010)", () => {
    const dp4 = { dpMeters: 4, isoBytes: 707_330_048 };
    expect(nextLadderStep([dp4])).toEqual({ kind: "build", dpMeters: 8 });
    expect(nextLadderStep([dp4, { dpMeters: 8, isoBytes: 666_173_440 }])).toEqual({
      kind: "ship",
      dpMeters: 8,
      isoBytes: 666_173_440,
    });
  });

  test("still over at 8 m: unshippable, with both rungs", () => {
    const tried = [
      { dpMeters: 4, isoBytes: CD_BYTES + 2 },
      { dpMeters: 8, isoBytes: CD_BYTES + 1 },
    ];
    expect(nextLadderStep(tried)).toEqual({ kind: "unshippable", tried });
  });

  test("rungs off the ladder, or built after one that fits, throw", () => {
    expect(() => nextLadderStep([{ dpMeters: 8, isoBytes: 1 }])).toThrow(/not the ladder's 4 m/);
    expect(() =>
      nextLadderStep([
        { dpMeters: 4, isoBytes: 1 },
        { dpMeters: 8, isoBytes: 1 },
      ]),
    ).toThrow(/already fits/);
  });
});

describe("the DP ladder from a row's tolerance", () => {
  test("ladderFrom: every rung from the start; a start off the ladder throws", () => {
    expect(ladderFrom(4)).toEqual([4, 8]);
    expect(ladderFrom(8)).toEqual([8]);
    expect(() => ladderFrom(6)).toThrow(/not on the ladder/);
  });

  test("a row at 8 m builds 8 m first, and is unshippable when that is over", () => {
    expect(nextLadderStep([], CD_BYTES, 8)).toEqual({ kind: "build", dpMeters: 8 });
    const over = { dpMeters: 8, isoBytes: CD_BYTES + 1 };
    expect(nextLadderStep([over], CD_BYTES, 8)).toEqual({ kind: "unshippable", tried: [over] });
    const fits = { dpMeters: 8, isoBytes: CD_BYTES };
    expect(nextLadderStep([fits], CD_BYTES, 8)).toEqual({ kind: "ship", ...fits });
    expect(() => nextLadderStep([{ dpMeters: 4, isoBytes: 1 }], CD_BYTES, 8)).toThrow(
      /not the ladder's 8 m/,
    );
  });
});
