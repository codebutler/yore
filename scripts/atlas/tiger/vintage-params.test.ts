import { describe, expect, test } from "bun:test";
import { SHP_WORKFLOW_POOL, vintageParams } from "./vintage-params.ts";

describe("the vintage workflow's per-year parameters", () => {
  test("a record year keeps the source and the build's default pool", () => {
    for (const y of [1990, 1992, 1999, 2000, 2001, 2002, 2003, 2004, 2005, 2006]) {
      expect(vintageParams(y, "uchicago")).toEqual({
        source: "uchicago",
        pool: null,
        net: null,
        note: null,
      });
      expect(vintageParams(y, "census")).toEqual({
        source: "census",
        pool: null,
        net: 1,
        note: null,
      });
    }
  });

  test("a shapefile year runs at the lower pool", () => {
    expect(SHP_WORKFLOW_POOL).toBe(4);
    for (let y = 2007; y <= 2024; y++) {
      expect(vintageParams(y, "uchicago")).toEqual({
        source: "uchicago",
        pool: 4,
        net: null,
        note: null,
      });
      expect(vintageParams(y, "census")).toEqual({
        source: "census",
        pool: 4,
        net: 1,
        note: null,
      });
    }
  });

  test("2025 and 2026, which UChicago lacks, read Census whatever was asked", () => {
    for (const year of [2025, 2026]) {
      const p = vintageParams(year, "uchicago");
      expect(p.source).toBe("census");
      expect(p.pool).toBe(4);
      expect(p.net).toBe(1);
      expect(p.note).toContain("no UChicago copy");
      expect(vintageParams(year, "census")).toEqual({
        source: "census",
        pool: 4,
        net: 1,
        note: null,
      });
    }
  });

  test("a year with no edition, or another source, is refused", () => {
    expect(() => vintageParams(1995, "uchicago")).toThrow(/not a TIGER source year/);
    expect(() => vintageParams(2010, "dir:/x")).toThrow(/not uchicago or census/);
  });

  test("the CLI prints GITHUB_OUTPUT lines", () => {
    const r = Bun.spawnSync([
      process.execPath,
      `${import.meta.dir}/vintage-params.ts`,
      "--year",
      "2025",
      "--source",
      "uchicago",
    ]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout.toString()).toBe("source=census\npool=4\nnet=1\n");
    const rt = Bun.spawnSync([
      process.execPath,
      `${import.meta.dir}/vintage-params.ts`,
      "--year",
      "1992",
      "--source",
      "census",
    ]);
    expect(rt.stdout.toString()).toBe("source=census\npool=\nnet=1\n");
  });
});
