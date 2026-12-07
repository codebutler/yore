// scripts/atlas/tiger/territory-checks.ts
// Per-year city, route, and San Juan block expectations for territory
// verification (scripts/atlas/verify-territories.ts), covering all 26 TIGER
// editions (1992–2025). Headless and dependency-free.

import { isSourceYear } from "./sources.ts";

export interface TerritoryStop {
  query: string;
  label: string;
}

export interface TerritoryAddressCheck {
  /** Candidate San Juan address queries tried in order until one matches. */
  queries: readonly string[];
  detail: string;
  lonMin: number;
  lonMax: number;
  latMin: number;
  latMax: number;
}

export interface TerritoryExpectations {
  routes: readonly (readonly [TerritoryStop, TerritoryStop])[];
  address: TerritoryAddressCheck;
}

/**
 * Historical place-name encodings and San Juan block queries for each TIGER
 * edition: 1992 uses pre-rename `Agana`, `]`, `subdistrict`, and `50 Calle Fortaleza`;
 * 1999 encodes Hagåtña as `Hagatn#a`; 2000–2025 use standard spelling and either
 * `104 Calle Fortaleza` or `104 Calle de la Fortaleza`.
 */
export function territoryExpectations(year: number): TerritoryExpectations {
  if (!isSourceYear(year)) {
    throw new Error(`${String(year)} is not a TIGER source year`);
  }
  const guamFrom: TerritoryStop =
    year === 1992
      ? { query: "Agana, GU", label: "Agana, GU" }
      : year === 1999
        ? { query: "Hagatn#a, GU", label: "Hagatn#a, GU" }
        : { query: "Hagåtña, Guam", label: "Hagåtña, GU" };
  const guamTo: TerritoryStop =
    year >= 2000
      ? { query: "Tamuning, Guam", label: "Tamuning, GU" }
      : { query: "Tamuning, GU", label: "Tamuning, GU" };
  const prTo: TerritoryStop =
    year === 1992
      ? { query: "Bayamo]n, PR", label: "Bayamo]n, PR" }
      : { query: "Bayamón, PR", label: "Bayamón, PR" };
  const viTo: TerritoryStop =
    year === 1992
      ? { query: "Coral Bay subdistrict, VI", label: "Coral Bay subdistrict, VI" }
      : { query: "Coral Bay, VI", label: "Coral Bay, VI" };

  return {
    routes: [
      [
        { query: "Pago Pago, AS", label: "Pago Pago, AS" },
        { query: "Tafuna, AS", label: "Tafuna, AS" },
      ],
      [guamFrom, guamTo],
      [
        { query: "Garapan, MP", label: "Garapan, MP" },
        { query: "San Vicente, MP", label: "San Vicente, MP" },
      ],
      [{ query: "San Juan, PR", label: "San Juan, PR" }, prTo],
      [{ query: "Cruz Bay, VI", label: "Cruz Bay, VI" }, viTo],
    ],
    address:
      year === 1992
        ? {
            queries: ["50 Calle Fortaleza, San Juan, PR"],
            detail: "San Juan, PR 00901",
            lonMin: -66.119,
            lonMax: -66.117,
            latMin: 18.464,
            latMax: 18.465,
          }
        : {
            queries: [
              "104 Calle Fortaleza, San Juan, PR",
              "104 Calle de la Fortaleza, San Juan, PR",
            ],
            detail: "San Juan, PR 00901",
            lonMin: -66.118,
            lonMax: -66.117,
            latMin: 18.464,
            latMax: 18.465,
          },
  };
}
