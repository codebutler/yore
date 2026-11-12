// apps/atlas/tiger/names.ts
// TIGER feature names: numbered routes, display names, street keys and the
// naming a NetRoad carries. A Feature is one name as filed (RT1's primary,
// or an RT5 alternate reached through RT4).
//
// Routes are read from `name + " " + type` only, whitespace-collapsed,
// case-insensitive and anchored, so "Old Route 9" or "County Rd 12" are
// never routes:
//   I:  "I-95", "I- 95", "I 95", "Interstate [Hwy|Highway] 95"
//   US: "(US|U S|United States) (Hwy|Highway|Rte|Route) 1"
//   S:  "State (Hwy|Highway|Rte|Route|Rd|Road) 9A"
// Pure and headless.

import type { RouteKind } from "../network.ts";
import type { TigerClass } from "./classes.ts";
import { directionalKey, foldWord, ordinalKey, streetTypeKey } from "./vocab.ts";

export interface Feature {
  dirp: string;
  name: string;
  type: string;
  dirs: string;
}

export interface Route {
  kind: "I" | "US" | "S";
  number: string;
}

const NUM = String.raw`(\d+[A-Z]?)`;
const ROUTE_PATTERNS: readonly (readonly [RegExp, Route["kind"]])[] = [
  [new RegExp(String.raw`^I-? ?${NUM}$`, "i"), "I"],
  [new RegExp(String.raw`^Interstate (?:Hwy |Highway )?${NUM}$`, "i"), "I"],
  [new RegExp(String.raw`^(?:US|U S|United States) (?:Hwy|Highway|Rte|Route) ${NUM}$`, "i"), "US"],
  [new RegExp(String.raw`^State (?:Hwy|Highway|Rte|Route|Rd|Road) ${NUM}$`, "i"), "S"],
];

const KIND_RANK: Readonly<Record<Route["kind"], number>> = { I: 0, US: 1, S: 2 };

function collapse(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** The numbered route a name designates, or null. */
export function parseRoute(f: Feature): Route | null {
  const s = collapse(`${f.name} ${f.type}`);
  for (const [re, kind] of ROUTE_PATTERNS) {
    const m = re.exec(s);
    if (m) return { kind, number: m[1]!.toUpperCase() };
  }
  return null;
}

/** A chain's route: the primary's, else the best alternate's (I > US > S, ties to the first in RT4 order). */
export function chainRoute(primary: Feature | null, alts: Feature[]): Route | null {
  const own = primary ? parseRoute(primary) : null;
  if (own) return own;
  let best: Route | null = null;
  for (const a of alts) {
    const r = parseRoute(a);
    if (r && (!best || KIND_RANK[r.kind] < KIND_RANK[best.kind])) best = r;
  }
  return best;
}

function canonicalRoute(r: Route): string {
  switch (r.kind) {
    case "I":
      return `I-${r.number}`;
    case "US":
      return `US Hwy ${r.number}`;
    case "S":
      return `State Hwy ${r.number}`;
  }
}

/**
 * A name as filed — `dirp name type dirs`, blanks collapsed, nothing expanded
 * or re-cased — except that a route designation is written one way
 * ("I- 95" → "I-95", "State Highway 9" → "State Hwy 9").
 */
export function displayName(f: Feature): string {
  const r = parseRoute(f);
  const middle = r ? canonicalRoute(r) : `${f.name} ${f.type}`;
  return collapse(`${f.dirp} ${middle} ${f.dirs}`);
}

/**
 * A name folded for matching: upper case, directionals and street types to
 * their keys (vocab.ts), spelled ordinals to numbers ("First" → "1ST"). When a
 * field is blank its part is taken from the name's words — a leading or
 * trailing directional, a trailing type — as long as a core word remains, so
 * "North Main Street" and dirp N + "Main" + "St" agree.
 */
export function streetParts(f: Feature): {
  dirp: string;
  core: string;
  type: string;
  dirs: string;
} {
  const words = foldWord(f.name).split(" ").filter(Boolean);
  let dirp = f.dirp.trim() ? (directionalKey(f.dirp) ?? foldWord(f.dirp)) : "";
  let type = f.type.trim() ? (streetTypeKey(f.type) ?? foldWord(f.type)) : "";
  let dirs = f.dirs.trim() ? (directionalKey(f.dirs) ?? foldWord(f.dirs)) : "";
  if (!dirs && !type && words.length > 1) {
    const d = directionalKey(words[words.length - 1]!);
    if (d) {
      dirs = d;
      words.pop();
    }
  }
  if (!type && words.length > 1) {
    const t = streetTypeKey(words[words.length - 1]!);
    if (t) {
      type = t;
      words.pop();
    }
  }
  if (!dirp && words.length > 1) {
    const d = directionalKey(words[0]!);
    if (d) {
      dirp = d;
      words.shift();
    }
  }
  const core = words.map((w) => ordinalKey(w) ?? w).join(" ");
  return { dirp, core, type, dirs };
}

/**
 * What a NetRoad shows: a route primary is its number; a named road whose
 * alternate is a route keeps its name and carries the number as `alt`; any
 * other road is its name at level "O". A ferry is level "F" whatever it is
 * named. A chain with no primary name but an alternate route is that route.
 */
export function netRoadNaming(
  primary: Feature | null,
  alts: Feature[],
  cls: TigerClass,
): { name: string; alt?: string; lvl: RouteKind } {
  const own = primary ? parseRoute(primary) : null;
  const route = own ?? chainRoute(null, alts);
  const named = primary ? displayName(primary) : "";
  let out: { name: string; alt?: string; lvl: RouteKind };
  if (route && (own || !named)) out = { name: route.number, lvl: route.kind };
  else if (route) out = { name: named, alt: route.number, lvl: route.kind };
  else out = { name: named, lvl: "O" };
  if (cls === "ferry") out.lvl = "F";
  return out;
}

/**
 * The identity two chains share when they are the same road: the route
 * ("S9", "I95", "US1") when the chain has one, else "N:" + the primary's
 * folded name ("N:COW HILL RD"; "N:" for an unnamed chain).
 */
export function routeIdentity(primary: Feature | null, alts: Feature[]): string {
  const r = chainRoute(primary, alts);
  if (r) return `${r.kind}${r.number}`;
  if (!primary) return "N:";
  const p = streetParts(primary);
  return `N:${[p.dirp, p.core, p.type, p.dirs].filter(Boolean).join(" ")}`;
}
