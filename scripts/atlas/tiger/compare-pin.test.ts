import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { comparePin, type Json } from "./compare-pin.ts";

const pin = {
  year: 1992,
  bytes: 100,
  sha256: "aa",
  parts: { places: 7, graph: 9 },
  counts: { roads: 3, byCfcc: { A41: 2 } },
  peakRssMb: 900,
  tools: { tippecanoe: "2.79.0" },
  stages: { sha256: { wallMs: 15 } },
};

describe("comparePin", () => {
  test("identical when only run-to-run fields differ", () => {
    const built = {
      ...pin,
      peakRssMb: 1,
      tools: { tippecanoe: "9" },
      pool: 6,
      source: "uchicago",
      stages: { sha256: { wallMs: 99 } },
    };
    expect(comparePin(built, pin)).toEqual([]);
  });

  test("names each differing key path", () => {
    const built = {
      ...pin,
      sha256: "bb",
      parts: { places: 8, graph: 9 },
      counts: { roads: 3, byCfcc: { A41: 2, A40: 1 } },
    };
    expect(comparePin(built, pin)).toEqual([
      'sha256: "aa" → "bb"',
      "parts.places: 7 → 8",
      "counts.byCfcc.A40: (absent) → 1",
    ]);
  });

  test("a missing pinned key differs", () => {
    const { bytes: _, ...built } = pin;
    expect(comparePin(built, pin)).toEqual(["bytes: 100 → (absent)"]);
  });

  test("the committed 1992 street fixture matches its pin", () => {
    const read = (p: string): Json => JSON.parse(readFileSync(p, "utf8")) as Json;
    expect(
      comparePin(
        read("test-fixtures/atlas-1992-ct-street.iso.json"),
        read("test-fixtures/tiger/pins/atlas-1992-ct-street.json"),
      ),
    ).toEqual([]);
  });
});
