// NHPN links → Atlas road classes and names. NHPN carries no TIGER CFCC, so
// each link gets the CFCC-shaped code of the class it routes as (A10, A20,
// A30, A40, A65): the street store, the router and the drawing read them as
// they read TIGER's, and `effectiveClass` of the code is the class.
//
// - Ferry: SURFACE 3 (the vintages that file SURFACE).
// - A1: full access control (ACONTROL 1); where the control is filed unknown
//   (0), the Interstate functional classes (1, 11). 2004 files no ACONTROL:
//   FCLASS 1, 11 and 12 ("Other Freeways & Expressways").
// - A2: the other principal arterials (2, 12, 14; 1 and 11 filed without
//   full control), or a link signed I or US.
// - A3: minor arterials and collectors (6, 7, 16, 17), or a link signed S.
// - A4: anything else, an undocumented class included (counted, never
//   promoted: 2004 files FCLASS 5 twice, which its metadata does not list).
//
// Signs become the route names TIGER files ("I95" → "I-95", "U1" → "US Hwy
// 1", "S15" → "State Hwy 15"), which names.ts parses into routes. Pure and
// headless.

import type { Feature } from "../../../apps/atlas/tiger/names.ts";
import type { NhpnLink } from "./read.ts";

/** The HPMS functional classes the metadata of every vintage lists (0 = not coded). */
export const DOCUMENTED_FCLASS: readonly number[] = [0, 1, 2, 6, 7, 8, 9, 11, 12, 14, 16, 17, 19];

export type NhpnCode = "A10" | "A20" | "A30" | "A40" | "A65";

export interface NhpnClassStats {
  /** Links by code. */
  byCode: Record<string, number>;
  /** A1 links by the evidence that made them A1. */
  a1By: Record<"acontrol" | "fclass", number>;
  /** Links with an FCLASS no vintage's metadata documents, by value. */
  undocumentedFclass: Record<string, number>;
  /** Links whose ACONTROL is outside 0–3, by value. */
  undocumentedAcontrol: Record<string, number>;
  /** Signs that do not read as I/U/S + a number, by prefix letter. */
  otherSigns: Record<string, number>;
}

export function newClassStats(): NhpnClassStats {
  return {
    byCode: {},
    a1By: { acontrol: 0, fclass: 0 },
    undocumentedFclass: {},
    undocumentedAcontrol: {},
    otherSigns: {},
  };
}

const bump = (r: Record<string, number>, k: string): void => {
  r[k] = (r[k] ?? 0) + 1;
};

/** The sign's route kind and number ("I95" → I 95, 2004's "IPR2" → I PR2), or null. */
export function signRoute(sign: string): { kind: "I" | "U" | "S"; number: string } | null {
  const m = /^([IUS])([A-Z]{0,2}\d+[A-Z]?)$/.exec(sign);
  if (!m) return null;
  return { kind: m[1] as "I" | "U" | "S", number: m[2] as string };
}

/** The class code of one link. */
export function nhpnCode(l: NhpnLink, stats: NhpnClassStats = newClassStats()): NhpnCode {
  if (!DOCUMENTED_FCLASS.includes(l.fclass)) bump(stats.undocumentedFclass, String(l.fclass));
  if (l.acontrol !== null && (l.acontrol < 0 || l.acontrol > 3))
    bump(stats.undocumentedAcontrol, String(l.acontrol));
  const kinds = new Set(l.signs.map((s) => signRoute(s)?.kind));
  let code: NhpnCode;
  if (l.ferry === true) code = "A65";
  else if (l.acontrol === 1) {
    code = "A10";
    stats.a1By.acontrol++;
  } else if (
    (l.acontrol === 0 && (l.fclass === 1 || l.fclass === 11)) ||
    (l.acontrol === null && (l.fclass === 1 || l.fclass === 11 || l.fclass === 12))
  ) {
    code = "A10";
    stats.a1By.fclass++;
  } else if ([1, 2, 11, 12, 14].includes(l.fclass) || kinds.has("I") || kinds.has("U"))
    code = "A20";
  else if ([6, 7, 16, 17].includes(l.fclass) || kinds.has("S")) code = "A30";
  else code = "A40";
  bump(stats.byCode, code);
  return code;
}

/** A link's names as TIGER-shaped features: its signs in order, then its local name. */
export function nhpnFeatures(l: NhpnLink, stats: NhpnClassStats = newClassStats()): Feature[] {
  const out: Feature[] = [];
  const seen = new Set<string>();
  const add = (name: string): void => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    out.push({ dirp: "", name, type: "", dirs: "" });
  };
  for (const s of l.signs) {
    const r = signRoute(s);
    if (!r) {
      bump(stats.otherSigns, s.slice(0, 1));
      continue;
    }
    add(
      r.kind === "I"
        ? `I-${r.number}`
        : r.kind === "U"
          ? `US Hwy ${r.number}`
          : `State Hwy ${r.number}`,
    );
  }
  add(l.name);
  return out;
}
