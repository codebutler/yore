// apps/atlas/tiger/classes.ts
// TIGER/Line Census Feature Class Codes (CFCC) → Atlas's effective road
// classes, their speeds, graph membership and tile draw class. The one speed
// table in code; Help cites it.
//
// The codes known here are the union of the A codes in the 1992 TIGER/Line
// Appendix E, the TIGER/Line 2000 documentation and the 2006 Second Edition
// documentation: A00–A08, A10–A19, A20–A29, A30–A39, A40–A49, A50–A53,
// A60–A67, A70–A75 (2006 adds A19/A29/A39/A49, A66, A67, A75). "Pxy"
// (provisional) codes are read as "Axy". Any other A/P code throws, so the
// build fails on a code it does not understand instead of dropping roads.
// Rulings 1 (A0x by route), 6 (A60 routable) and 9 (2006 codes) of the TIGER
// plan (docs/superpowers/plans/2026-11-12-atlas-tiger.md). Pure and headless.

import type { Route } from "./names.ts";

export type TigerClass = "A1" | "A2" | "A3" | "A4" | "A6" | "ramp" | "ferry";

/** Estimated speeds, mph (Global Constraints of the TIGER plan). */
export const TIGER_MPH: Readonly<Record<TigerClass, number>> = {
  A1: 60,
  A2: 50,
  A3: 40,
  A4: 25,
  A6: 15,
  ramp: 30,
  ferry: 10,
};
export const TIGER_MAX_MPH = 60;

/** A CFCC that starts with A or P but is not in any edition's documentation. */
export class UnknownCfccError extends Error {
  readonly cfcc: string;
  constructor(cfcc: string) {
    super(`unknown CFCC ${JSON.stringify(cfcc)}`);
    this.name = "UnknownCfccError";
    this.cfcc = cfcc;
  }
}

/**
 * The other feature class letters the 2000 and 2006 docs list (Chapter 3,
 * "Census Feature Class Codes"; 1992 Appendix E has all but G): railroad,
 * miscellaneous ground transportation, landmark, physical feature,
 * nonvisible, Census Bureau usage, hydrography, not yet classified.
 */
const NOT_ROADS = new Set(["B", "C", "D", "E", "F", "G", "H", "X"]);

const KNOWN = new Set<number>([
  ...range(0, 8),
  ...range(10, 19),
  ...range(20, 29),
  ...range(30, 39),
  ...range(40, 49),
  ...range(50, 53),
  ...range(60, 67),
  ...range(70, 75),
]);

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

/**
 * The class a chain routes as, or null when it is not routable. `route` is
 * the chain's route (`chainRoute`); it classes 1992's A0x "category unknown"
 * roads: I or US → A2, S → A3, else A4 (ruling 1). Throws `UnknownCfccError`
 * on an A/P code no edition documents and on a letter no edition lists (a
 * lower-case or blank code included); B C D E F G H X are not roads (null).
 */
export function effectiveClass(cfcc: string, route: Route | null): TigerClass | null {
  if (NOT_ROADS.has(cfcc[0] ?? "")) return null;
  if (!/^[AP]\d\d$/.test(cfcc)) throw new UnknownCfccError(cfcc);
  const n = Number(cfcc.slice(1));
  if (!KNOWN.has(n)) throw new UnknownCfccError(cfcc);
  const major = Math.floor(n / 10);
  switch (major) {
    case 0:
      if (route?.kind === "I" || route?.kind === "US") return "A2";
      return route?.kind === "S" ? "A3" : "A4";
    case 1:
      return "A1";
    case 2:
      return "A2";
    case 3:
      return "A3";
    case 4:
      return "A4";
    case 6:
      if (n === 63) return "ramp";
      if (n === 65) return "ferry";
      if (n === 66) return null; // gated barrier
      return "A6"; // A60, A61, A62, A64, A67 (toll booth)
    default:
      return null; // A5x (vehicular trails), A7x (other thoroughfares, A75 Census internal)
  }
}

/** Whether a class is in the long-distance graph (local tiles hold every routable chain). */
export function inGraph(c: TigerClass): boolean {
  return c === "A1" || c === "A2" || c === "A3" || c === "ramp" || c === "ferry";
}

/**
 * Whether a chain is in the long-distance graph: its class is (`inGraph`), or
 * it is an A4 chain filed under a numbered route (any identity that is not a
 * bare name, "N:…"). A numbered route's stretch classed A4 (CT 81's one A4
 * chain in 2006 Middlesex, CT 17's town streets) would otherwise cut the
 * route in two, and long routes would detour round the gap (the oracle's
 * escalation step 2, TIGER Task 8).
 */
export function inGraphChain(c: { cls: TigerClass; identities: string[] }): boolean {
  return inGraph(c.cls) || (c.cls === "A4" && c.identities.some((id) => !id.startsWith("N:")));
}

/**
 * The class codes of the streets on the 1980 GBF/DIME disc (atlas-1980).
 * DIME files no road class: the codes are read from what DIME does file, a
 * street's name and type (scripts/atlas/tiger/dime-assemble.ts
 * `dimeDrawCode`), and they set how a street draws, never how it routes
 * (the disc has no routing). "DIME" is any other street.
 */
export const DIME_DRAW_CODES: Readonly<Record<string, "P" | "S" | "A" | "L">> = {
  "DIME-P": "P",
  "DIME-S": "S",
  "DIME-A": "A",
  DIME: "L",
};

/** The code of a DIME street with no route or major type in its name (draws as "L"). */
export const DIME_CODE = "DIME";

/** Whether a class code is one of the DIME disc's (`DIME_DRAW_CODES`). */
export function isDimeCode(cfcc: string): boolean {
  return Object.hasOwn(DIME_DRAW_CODES, cfcc);
}

/**
 * The class codes of the 1997 street disc (atlas-1997-streets), read from
 * Microsoft Expedia Streets 98's own road categories: each road part belongs
 * to one "{RESERVED}Anonymous Road - <category>" object, and the category
 * names say how big the road is (scripts/atlas/mappoint/expedia.ts
 * `expediaRoadCode`). Like DIME's, they set how a street draws, never how
 * it routes. "EXP" is a minor or local road.
 */
export const EXPEDIA_DRAW_CODES: Readonly<Record<string, "P" | "S" | "A" | "L">> = {
  "EXP-P": "P",
  "EXP-S": "S",
  "EXP-A": "A",
  EXP: "L",
};

/** Whether a class code is one of the 1997 Expedia disc's (`EXPEDIA_DRAW_CODES`). */
export function isExpediaCode(cfcc: string): boolean {
  return Object.hasOwn(EXPEDIA_DRAW_CODES, cfcc);
}

/**
 * The class codes of the chains on the 1994 disc (atlas-1994), read from
 * Strategic Mapping's geocoder files built from TIGER/Line 1994
 * (scripts/atlas/tiger94/assemble.ts `ghpDrawCode`). The files keep a
 * drawing layer, not a road class (a ramp is filed as a street), so the
 * codes set how a chain draws, never how it routes (the disc has no routing):
 * "GHP-P" an Interstate, "GHP-S" a highway or a chain filed under an
 * Interstate or US route, "GHP-A" one filed under a state route, "GHP" any
 * other street.
 */
export const GHP_DRAW_CODES: Readonly<Record<string, "P" | "S" | "A" | "L">> = {
  "GHP-P": "P",
  "GHP-S": "S",
  "GHP-A": "A",
  GHP: "L",
};

/** Whether a class code is one of the 1994 disc's (`GHP_DRAW_CODES`). */
export function isGhpCode(cfcc: string): boolean {
  return Object.hasOwn(GHP_DRAW_CODES, cfcc);
}

/** Draw classes supplied directly by a regional edition's decoder. */
export type RoadDrawClass = "P" | "S" | "A" | "L" | "O";
export function isRoadDrawClass(code: string): code is RoadDrawClass {
  return code === "P" || code === "S" || code === "A" || code === "L" || code === "O";
}

/**
 * The tile `cls` a road draws as: A1 → P, A2 → S, A3 → A, A4 → L, anything
 * else (special roads, ramps, ferries, roads that do not route) → O. Classing
 * by effect puts a 1992 A0x numbered highway with its peers. A DIME, 1994
 * or 1997 Expedia chain (no routing class) draws as its code says
 * (`DIME_DRAW_CODES`, `GHP_DRAW_CODES`, `EXPEDIA_DRAW_CODES`).
 */
export function drawClass(c: TigerClass | null, cfcc: string): "P" | "S" | "A" | "L" | "O" {
  if (c === null && isRoadDrawClass(cfcc)) return cfcc;
  if (c === null && isDimeCode(cfcc)) return DIME_DRAW_CODES[cfcc] ?? "L";
  if (c === null && isExpediaCode(cfcc)) return EXPEDIA_DRAW_CODES[cfcc] ?? "L";
  if (c === null && isGhpCode(cfcc)) return GHP_DRAW_CODES[cfcc] ?? "L";
  switch (c) {
    case "A1":
      return "P";
    case "A2":
      return "S";
    case "A3":
      return "A";
    case "A4":
      return "L";
    default:
      return "O";
  }
}

/** An S1… MTFCC that no shapefile edition documents, or a code that is not an S1xyz road code. */
export class UnknownMtfccError extends Error {
  readonly mtfcc: string;
  constructor(mtfcc: string) {
    super(`unknown MTFCC ${JSON.stringify(mtfcc)}`);
    this.name = "UnknownMtfccError";
    this.mtfcc = mtfcc;
  }
}

/**
 * The road MAF/TIGER Feature Class Codes of the shapefile documentation
 * (Appendix E, "S1" Road/Path Features), as routed or drawn only: the 14 every
 * year from 2007 to 2021 documents, and S1810 (Winter Trail), which the 2022
 * to 2025 documentation adds. S1750 is "Internal Census Bureau use"; S1740
 * (private service roads) is drawn but not routed (ruling 3 of the
 * shapefile-years plan). S1810 is drawn, not routed: a trail used in winter
 * (a snowmobile or ice road) is no road for driving directions. The table is
 * one for every year, so 2020's few S1810 edges (Alaska, filed before the
 * code was documented) are drawn too.
 */
export const MTFCC_ROADS: Readonly<Record<string, "routed" | "drawn">> = {
  S1100: "routed",
  S1200: "routed",
  S1400: "routed",
  S1630: "routed",
  S1640: "routed",
  S1500: "drawn",
  S1710: "drawn",
  S1720: "drawn",
  S1730: "drawn",
  S1740: "drawn",
  S1750: "drawn",
  S1780: "drawn",
  S1810: "drawn",
  S1820: "drawn",
  S1830: "drawn",
};

/**
 * The class an MTFCC road routes as, or null when it is drawn only. S1200 is
 * A2 on an Interstate or US route and A3 otherwise. Throws `UnknownMtfccError`
 * on a code that is not `^S1\d{3}$` and on an S1 code outside the table.
 */
export function mtfccClass(mtfcc: string, route: Route | null): TigerClass | null {
  if (!/^S1\d{3}$/.test(mtfcc) || !Object.hasOwn(MTFCC_ROADS, mtfcc)) {
    throw new UnknownMtfccError(mtfcc);
  }
  switch (mtfcc) {
    case "S1100":
      return "A1";
    case "S1200":
      return route?.kind === "I" || route?.kind === "US" ? "A2" : "A3";
    case "S1400":
      return "A4";
    case "S1630":
      return "ramp";
    case "S1640":
      return "A6";
    default:
      return null;
  }
}

/**
 * The class of a chain's code, whichever system the disc uses: `^S\d{4}$` is an
 * MTFCC, anything else a CFCC. A disc never mixes the two.
 */
export function codeClass(code: string, route: Route | null): TigerClass | null {
  return /^S\d{4}$/.test(code) ? mtfccClass(code, route) : effectiveClass(code, route);
}
