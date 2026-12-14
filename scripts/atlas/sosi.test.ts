import { describe, expect, test } from "bun:test";
import { parseSosi, parseSosiSsr } from "./sosi.ts";

describe("parseSosi", () => {
  test("decodes ISO8859-10 header, UTM 32N KURVE with multiple NØ blocks, and TEKST", () => {
    // 0xf8 in ISO-8859-10 is 'ø', 0xd8 is 'Ø', 0xe5 is 'å'
    const raw = [
      ".HODE",
      "..TEGNSETT ISO8859-10",
      "..TRANSPAR",
      "...KOORDSYS 22",
      "...ENHET 0.01",
      "...ORIGO-N\xD8 0 0",
      "! comment line",
      ".KURVE 10:",
      "..OBJTYPE SenterlinjeVeg",
      "..VEGTYPE E",
      "..VEGNUMMER 18",
      "..N\xD8",
      "664279000 59746000 ...KP 999",
      "..N\xD8",
      "664280000 59747000",
      ".TEKST 11:",
      "..OBJTYPE Tekst",
      "..NAVNTYPE 100",
      '..SSR "Troms\xF8" * 12345',
      '..STRENG "Troms\xF8"',
      "..N\xD8",
      "664279000 59746000",
      ".SLUTT",
    ].join("\r\n");
    const bytes = Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
    const features = [...parseSosi(bytes, "test.sos")];

    expect(features).toHaveLength(2);
    expect(features[0]?.kind).toBe("KURVE");
    expect(features[0]?.attrs.OBJTYPE).toBe("SenterlinjeVeg");
    expect(features[0]?.attrs.VEGTYPE).toBe("E");
    expect(features[0]?.attrs.VEGNUMMER).toBe("18");
    expect(features[0]?.coords).toHaveLength(2);
    // Oslo centre (UTM 32N: N=6642790, E=597460 -> ~10.75°E, 59.91°N)
    const pt0 = features[0]?.coords[0];
    expect(pt0).toBeDefined();
    if (pt0) {
      expect(pt0[0]).toBeCloseTo(10.743, 2);
      expect(pt0[1]).toBeCloseTo(59.912, 2);
    }

    expect(features[1]?.kind).toBe("TEKST");
    expect(features[1]?.attrs.STRENG).toBe("Tromsø");
    expect(parseSosiSsr(features[1]?.attrs.SSR ?? "")).toEqual({ name: "Tromsø", id: "12345" });
  });

  test("handles 3D NØH coordinates and UTM 33N (Svalbard)", () => {
    const raw = [
      ".HODE",
      "..TEGNSETT ISO8859-10",
      "..TRANSPAR",
      "...KOORDSYS 23",
      "...ENHET 0.01",
      "...ORIGO-N\xD8 0 0",
      ".KURVE 1:",
      "..OBJTYPE Veg",
      "..N\xD8H",
      "868400000 51400000 1500 ...KP 1",
      "868410000 51410000 1600",
      ".SLUTT",
    ].join("\n");
    const bytes = Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
    const features = [...parseSosi(bytes, "svalbard.sos")];
    expect(features).toHaveLength(1);
    expect(features[0]?.coords).toHaveLength(2);
    // Longyearbyen area (~15.6°E, ~78.2°N)
    const pt = features[0]?.coords[0];
    expect(pt).toBeDefined();
    if (pt) {
      expect(pt[0]).toBeGreaterThan(15);
      expect(pt[0]).toBeLessThan(16.5);
      expect(pt[1]).toBeGreaterThan(78);
      expect(pt[1]).toBeLessThan(78.5);
    }
  });

  test("parseSosiSsr parses unquoted and quoted SSR values", () => {
    expect(parseSosiSsr("Oslo * 72627")).toEqual({ name: "Oslo", id: "72627" });
    expect(parseSosiSsr('"Hovin, søndre" * 73615')).toEqual({
      name: "Hovin, søndre",
      id: "73615",
    });
  });
});
