import { expect, test } from "bun:test";
import { digestLines, type DiscRecord } from "./digest.ts";

const record: DiscRecord = {
  year: 2006,
  bytes: 5920587776,
  sha256: "ab".repeat(32),
  parts: { pmtiles: 2941077462, graph: 86742373 },
  counts: {
    counties: 3141,
    unknownCfcc: {},
    unparsedRouteLike: { "Illinois Route 4": 12, "SC S-10-22": 3 },
  },
  peakRssMb: 6359,
  stages: {
    "graph build": { wallMs: 9123, cores: 1.02 },
    tippecanoe: { wallMs: 600000, cores: 7.5, childPeakRssMb: 2652 },
  },
};

test("the digest has the key fields and summarises map-valued counts", () => {
  const md = digestLines(record, 3112).join("\n");
  expect(md).toContain("| ISO | 5646.3 MB (5,920,587,776 B) |");
  expect(md).toContain(`| sha256 | \`${"ab".repeat(32)}\` |`);
  expect(md).toContain("| peak RSS (Bun) | 6,359 MB |");
  expect(md).toContain("| wall | 3,112 s |");
  expect(md).toContain("| graph | 82.7 MB |");
  expect(md).toContain("| counties | 3,141 |");
  expect(md).toContain("| unknownCfcc | 0 keys, total 0 |");
  expect(md).toContain("| unparsedRouteLike | 2 keys, total 15 |");
  expect(md).toContain("| tippecanoe | 600.0 s | 7.5 | 2,652 MB |");
  expect(md).not.toContain("Illinois Route 4");
});

test("the digest stays short", () => {
  expect(digestLines(record).length).toBeLessThan(40);
});

test("a disc with a chosen tolerance shows it; one without has no row", () => {
  expect(digestLines({ ...record, levers: { dpMeters: 8 } })).toContain(
    "| Douglas-Peucker | 8 m |",
  );
  expect(digestLines(record).join("\n")).not.toContain("Douglas-Peucker");
});
