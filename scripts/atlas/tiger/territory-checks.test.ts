import { describe, expect, test } from "bun:test";
import { RELEASE_ROOT, isSourceYear } from "./sources.ts";
import { territoryExpectations } from "./territory-checks.ts";

const ALL_YEARS = Object.keys(RELEASE_ROOT).map(Number).filter(isSourceYear);

describe("territoryExpectations", () => {
  test("every configured TIGER source year has 5 island routes and San Juan address queries", () => {
    expect(ALL_YEARS).toHaveLength(26);
    for (const y of ALL_YEARS) {
      const exp = territoryExpectations(y);
      expect(exp.routes).toHaveLength(5);
      expect(exp.address.queries.length).toBeGreaterThan(0);
      expect(exp.address.detail).toBe("San Juan, PR 00901");
    }
  });

  test("1992 historical names and 50 Calle Fortaleza query", () => {
    const exp = territoryExpectations(1992);
    expect(exp.routes[1]).toEqual([
      { query: "Agana, GU", label: "Agana, GU" },
      { query: "Tamuning, GU", label: "Tamuning, GU" },
    ]);
    expect(exp.routes[3]?.[1].label).toBe("Bayamo]n, PR");
    expect(exp.routes[4]?.[1].label).toBe("Coral Bay subdistrict, VI");
    expect(exp.address.queries).toEqual(["50 Calle Fortaleza, San Juan, PR"]);
  });

  test("1999 uses Hagatn#a and 2000–2025 accept both Fortaleza spellings", () => {
    expect(territoryExpectations(1999).routes[1]).toEqual([
      { query: "Hagatn#a, GU", label: "Hagatn#a, GU" },
      { query: "Tamuning, GU", label: "Tamuning, GU" },
    ]);
    for (const y of ALL_YEARS.filter((yr) => yr >= 2000)) {
      const exp = territoryExpectations(y);
      expect(exp.routes[1]).toEqual([
        { query: "Hagåtña, Guam", label: "Hagåtña, GU" },
        { query: "Tamuning, Guam", label: "Tamuning, GU" },
      ]);
      expect(exp.routes[3]?.[1].label).toBe("Bayamón, PR");
      expect(exp.routes[4]?.[1].label).toBe("Coral Bay, VI");
      expect(exp.address.queries).toEqual([
        "104 Calle Fortaleza, San Juan, PR",
        "104 Calle de la Fortaleza, San Juan, PR",
      ]);
    }
  });

  test("unsupported years throw", () => {
    for (const y of [1994, 2004, 2026]) {
      expect(() => territoryExpectations(y)).toThrow(/not a TIGER source year/);
    }
  });
});
