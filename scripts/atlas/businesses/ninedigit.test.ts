import { describe, expect, test } from "bun:test";
import { decodeRecords, rangesHolding, readStreetBlock, type ZipPlus4Range } from "./ninedigit.ts";

const hex = (s: string) => Uint8Array.from(s.split(/\s+/).filter(Boolean), (h) => parseInt(h, 16));

// Middlefield, CT 06455: Algonquin Road's records and the block's default
// record, as on the disc. ZIP.EXE lists the same six ranges for the street.
const DEFAULT =
  "1e c4 01 45 24 38 02 96 26 06 56 32 30 33 38 b1 1f 00 01 37 19 00 00 6a 0b 04 08 03 07 07 00 00 00";
const ALGONQUIN =
  "8d c4 01 45 06 34 72 19 c4 08 45 0a 72 03 c4 0c 45 10 72 01 c4 11 45 3c 38 72 01 c4 01 45 3a 34 72 01";

function streetBlock(): Uint8Array {
  const dat = hex(ALGONQUIN);
  const head = new Uint8Array(37 * 4);
  const name = "ALGONQUIN"
    .split("")
    .map((c, i, a) => c.charCodeAt(0) | (i === a.length - 1 ? 0x80 : 0));
  const offsets = new Uint8Array(8);
  new DataView(offsets.buffer).setUint32(4, dat.length, true);
  return Uint8Array.from([...head, ...name, 0, 0, ...offsets, ...hex(DEFAULT)]);
}

describe("9-DIGIT ZIP Code Directory", () => {
  test("a street's records, from the block's default record", () => {
    const { names, offsets, defaults } = readStreetBlock(streetBlock());
    expect(names.get(0)).toBe("ALGONQUIN");
    expect(defaults).toMatchObject({
      lo: 1,
      hi: 37,
      par: 8,
      p4lo: 1035,
      zip: 6455,
      suffix: 150,
      type: 6,
    });
    const recs = decodeRecords(hex(ALGONQUIN), offsets[0] ?? 0, offsets[1] ?? 0, defaults);
    expect(recs.map((r) => [r.lo, r.hi, r.par, r.p4lo, r.p4hi])).toEqual([
      [1, 37, 8, 1035, 1035],
      [2, 8, 4, 1060, 1060],
      [10, 20, 4, 1063, 1063],
      [22, 38, 4, 1064, 1064],
      [39, 99, 8, 1065, 1065],
      [40, 98, 4, 1066, 1066],
    ]);
  });

  test("PO box ranges carry a ZIP+4 range; a front-coded string range", () => {
    // Middle Haddam, CT 06456's PO boxes: box "-" at 0150, then 1–59 at 0001–0059.
    const recs = decodeRecords(hex("c2 01 ad 24 11 00 6a 96 00 c4 01 45 3a 78 95 71 3a"), 0, 17, {
      ...readStreetBlock(streetBlock()).defaults,
      p4lo: 0,
      p4hi: 0,
    });
    expect(recs.map((r) => [r.lo, r.hi, r.type, r.p4lo, r.p4hi])).toEqual([
      ["-", "-", 4, 150, 150],
      [1, 59, 4, 1, 59],
    ]);
  });

  test("a record that does not start with a record byte is refused", () => {
    expect(() =>
      decodeRecords(hex("45 06"), 0, 2, readStreetBlock(streetBlock()).defaults),
    ).toThrow();
  });

  test("the ranges that hold a house number, by parity", () => {
    const r = (lo: number, hi: number, parity: ZipPlus4Range["parity"]): ZipPlus4Range => ({
      zip: "06455",
      plus4lo: 1,
      plus4hi: 1,
      type: 6,
      predir: "",
      name: "ALGONQUIN",
      suffix: "RD",
      postdir: "",
      lo,
      hi,
      parity,
    });
    const ranges = [r(1, 37, "odd"), r(2, 8, "even"), r(1, 99, "both")];
    expect(rangesHolding(ranges, 7)).toEqual([ranges[0], ranges[2]]);
    expect(rangesHolding(ranges, 8)).toEqual([ranges[1], ranges[2]]);
    expect(rangesHolding(ranges, 100)).toEqual([]);
  });
});
