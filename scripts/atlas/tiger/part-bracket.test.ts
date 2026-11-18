// part-bracket.ts: a street disc's parts against the spec's national brackets.

import { expect, test } from "bun:test";
import { bracketReport, CD_BYTES, SPEC_BRACKETS } from "./part-bracket.ts";

const MB = 1e6;

/** A 2006 record whose parts sit inside their brackets but whose ISO is over the CD. */
function record(over: Record<string, number> = {}): {
  year: number;
  bytes: number;
  parts: Record<string, number>;
} {
  return {
    year: 2006,
    bytes: CD_BYTES + 5 * MB,
    parts: {
      streets: 500 * MB,
      streetsNames: 70 * MB,
      graph: 18 * MB,
      lines: 10 * MB,
      address: 190 * MB,
      places: 2 * MB,
      highways: 1 * MB,
      ...over,
    },
  };
}

test("a record over the CD flags the total; geometry outside its bracket is marked", () => {
  const within = bracketReport(record());
  expect(within).toHaveLength(7);
  for (const l of within.slice(0, 5)) expect(l).toMatch(/ within$/);
  expect(within[0]).toMatch(/^geometry +430\.00 MB {2}spec est\. 400–450 MB {2}within$/);
  expect(within[1]).toMatch(/^names +70\.00 MB/);
  expect(within[6]).toMatch(/OVER by 5\.00 MB$/);

  // Geometry 520 MB (streets 590 less 70 of names): above its bracket.
  const big = bracketReport({ ...record({ streets: 590 * MB }), bytes: CD_BYTES - 1 * MB });
  expect(big[0]).toMatch(/^geometry +520\.00 MB .* ABOVE$/);
  expect(big[6]).toMatch(/fits, margin 1\.00 MB$/);
  // And below.
  expect(bracketReport(record({ streets: 100 * MB }))[0]).toMatch(/ below$/);
});

test("the brackets are the spec's national table; an unknown year or a pmtiles record is refused", () => {
  expect(CD_BYTES).toBe(650 * 1048576);
  expect(SPEC_BRACKETS[1992].geometry).toEqual([215, 330]);
  expect(SPEC_BRACKETS[2006].address).toEqual([187, 195]);
  expect(() => bracketReport({ ...record(), year: 1999 })).toThrow(/no spec bracket for 1999/);
  expect(() => bracketReport({ year: 2006, bytes: 1, parts: { pmtiles: 1 } })).toThrow(
    /not a street-format record/,
  );
});
