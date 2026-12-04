import { describe, expect, test } from "bun:test";
import { parseRange } from "./range.js";

describe("parseRange", () => {
  test.each([
    ["bytes=0-99", null, { offset: 0, length: 100 }],
    ["bytes=900-", null, { offset: 900, length: 100 }],
    ["bytes=-100", null, { offset: 900, length: 100 }],
    ["bytes=1000-1001", null, "unsatisfiable"],
    ["bytes=0-1,5-6", null, null],
    ["bytes=0-9", '"other"', null],
    [null, null, null],
  ])("parses %j with If-Range %j", (header, ifRange, expected) => {
    expect(parseRange(header, ifRange, '"e"', 1000)).toEqual(expected);
  });
});
