import { describe, expect, test } from "bun:test";
import { byteSize } from "./number-format.ts";

describe("byteSize", () => {
  test("decimal units: the size a package's catalog row says", () => {
    // Atlas 1992's national street disc: one size in every UI that shows it.
    expect(byteSize(491_192_320)).toBe("491 MB");
    expect(byteSize(0)).toBe("0 B");
    expect(byteSize(512)).toBe("512 B");
    expect(byteSize(41_000)).toBe("41 KB");
    expect(byteSize(999_499)).toBe("999 KB");
    expect(byteSize(999_500)).toBe("1 MB");
    expect(byteSize(999_600_000)).toBe("1 GB");
    expect(byteSize(2_500_000_000)).toBe("2.5 GB");
    expect(byteSize(12_000_000_000_000)).toBe("12 TB");
  });

  test("a count that is not a size gives nothing", () => {
    expect(byteSize(-1)).toBe("");
    expect(byteSize(Number.NaN)).toBe("");
    expect(byteSize(Number.POSITIVE_INFINITY)).toBe("");
  });
});
