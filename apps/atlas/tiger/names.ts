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
//   S:  "State (Hwy|Highway|Rte|Route|Rd|Road) 9A", "St (Rte|Hwy) 151",
//       a state's name or postal code before the word ("Illinois Route 4",
//       "IL Route 4", "Vt Rte 9", "Kansas State Highway 96"; never "Co",
//       which TIGER uses for County), and South Carolina's secondary roads
//       ("State Hwy S-10-123", numbered S-county-road; only for a chain in
//       South Carolina, `RouteContext.sc`).
// A trailing variant — "(Alt)" (2000/2006 "State Highway 17 (Alt)"), "Alt",
// "(Bus)", "Business", "Byp", "(Bypass)", "(Scenic)", "Truck", "Spur", "Loop",
// "Link" — keeps the route as a road of its own: identity S17ALT or
// US1BUS, shown "17 Alt", "1 Bus" (`VARIANTS`). A connector ("I-95
// Connector") is a road of its own name, not a variant of the route.
// A bare "Route 80" (1992) names no kind and stays unmatched.
// Pure and headless.

import { atIndex, must } from "../must.ts";
import type { RouteKind } from "../network.ts";
import { STATE_ABBR } from "../states.ts";
import type { TigerClass } from "./classes.ts";
import { directionalKey, foldWord, ordinalKey, streetTypeKey } from "./vocab.ts";

export interface Feature {
  dirp: string;
  name: string;
  type: string;
  dirs: string;
}

/** A route's variant as shown ("17 Alt", "1 Bus"); its identity suffix is the upper case. */
export type RouteVariant = "Alt" | "Bus" | "Byp" | "Scenic" | "Truck" | "Spur" | "Loop" | "Link";

export interface Route {
  kind: "I" | "US" | "S";
  /** "9", "9A", or a South Carolina secondary road's "S-10-123". */
  number: string;
  /** A variant route ("17 (Alt)", "1 (Bus)"): a road of its own, not route 17. */
  variant?: RouteVariant;
}

/** How a variant is filed → as shown. Keys are lower case without spaces ("bus rte" is "busrte"). */
const VARIANT_PHRASES: readonly (readonly [string, RouteVariant])[] = [
  ["alt", "Alt"],
  ["alternate", "Alt"],
  ["bus", "Bus"],
  ["business", "Bus"],
  ["bus rte", "Bus"],
  ["business route", "Bus"],
  ["byp", "Byp"],
  ["bypass", "Byp"],
  ["scenic", "Scenic"],
  ["truck", "Truck"],
  ["trk", "Truck"],
  ["spur", "Spur"],
  ["loop", "Loop"],
  ["link", "Link"],
];
const variantKey = (s: string): string => s.toLowerCase().replace(/\s+/g, "");
export const VARIANTS: Readonly<Record<string, RouteVariant>> = Object.fromEntries(
  VARIANT_PHRASES.map(([w, v]) => [variantKey(w), v]),
);
/** A variant spoken in full ("17 Alt" is read "17 Alternate"). */
export const VARIANT_SPOKEN: Readonly<Record<RouteVariant, string>> = {
  Alt: "Alternate",
  Bus: "Business",
  Byp: "Bypass",
  Scenic: "Scenic",
  Truck: "Truck",
  Spur: "Spur",
  Loop: "Loop",
  Link: "Link",
};

const VARIANT_WORDS = VARIANT_PHRASES.map(([w]) => w)
  .sort((a, b) => b.length - a.length)
  .map((w) => w.replace(" ", " ?"))
  .join("|");
const VARIANT = String.raw`(?: ?\((${VARIANT_WORDS})\)| (${VARIANT_WORDS}))?`;
const NUM = String.raw`(\d+[A-Z]?)${VARIANT}`;
/** A state route's number; in South Carolina also its secondary roads' "S-10-123". */
const STATE_NUM = String.raw`(\d+[A-Z]?)${VARIANT}`;
const SC_NUM = String.raw`(\d+[A-Z]?|S-\d+(?:-\d+)?)${VARIANT}`;
/** A state's name or postal code ("Co" is County's abbreviation in TIGER, never Colorado's). */
const STATE_WORD = [...Object.keys(STATE_ABBR), ...Object.values(STATE_ABBR)]
  .filter((w) => w !== "CO")
  .sort((a, b) => b.length - a.length)
  .join("|");
function routePatterns(stateNum: string): readonly (readonly [RegExp, Route["kind"]])[] {
  return [
    [new RegExp(String.raw`^I-? ?${NUM}$`, "i"), "I"],
    [new RegExp(String.raw`^Interstate (?:Hwy |Highway )?${NUM}$`, "i"), "I"],
    [
      new RegExp(String.raw`^(?:US|U S|United States) (?:Hwy|Highway|Rte|Route) ${NUM}$`, "i"),
      "US",
    ],
    [new RegExp(String.raw`^State (?:Hwy|Highway|Rte|Route|Rd|Road) ${stateNum}$`, "i"), "S"],
    [new RegExp(String.raw`^St (?:Rte|Hwy) ${stateNum}$`, "i"), "S"],
    [
      new RegExp(
        String.raw`^(?:${STATE_WORD}) (?:State )?(?:Hwy|Highway|Rte|Route) ${stateNum}$`,
        "i",
      ),
      "S",
    ],
  ];
}
const ROUTE_PATTERNS = routePatterns(STATE_NUM);
const SC_PATTERNS = routePatterns(SC_NUM);

const KIND_RANK: Readonly<Record<Route["kind"], number>> = { I: 0, US: 1, S: 2 };

function collapse(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/**
 * Where a chain lies, for the spellings only one state uses: `sc` reads
 * South Carolina's secondary roads ("State Hwy S-10-123"). The build sets it
 * for a chain wholly in South Carolina (a border chain, with no single
 * state, does not get it).
 */
export interface RouteContext {
  sc?: boolean;
}

/** The numbered route a name designates, or null. */
export function parseRoute(f: Feature, ctx: RouteContext = {}): Route | null {
  const s = collapse(`${f.name} ${f.type}`);
  for (const [re, kind] of ctx.sc ? SC_PATTERNS : ROUTE_PATTERNS) {
    const m = re.exec(s);
    if (m) {
      const r: Route = { kind, number: atIndex(m, 1).toUpperCase() };
      const v = m[2] ?? m[3];
      if (v) r.variant = must(VARIANTS[variantKey(v)], "VARIANTS entry");
      return r;
    }
  }
  return null;
}

/** Plain routes first, then variants, Scenic last (a scenic designation rides a route it does not name). */
function tier(r: Route): number {
  return !r.variant ? 0 : r.variant === "Scenic" ? 2 : 1;
}

/**
 * A chain's route: the best of its names' routes — a plain route over any
 * variant, Scenic last (`tier`); within a tier the primary's, else the best
 * alternate's (I > US > S, ties to the first in RT4 order). Rhode Island
 * files RI 1A's chains under "State Hwy 1 Alt" and "US Hwy 1 (Scenic)": they
 * are RI 1 Alt, not US 1 Scenic.
 */
export function chainRoute(
  primary: Feature | null,
  alts: Feature[],
  ctx: RouteContext = {},
): Route | null {
  let best: Route | null = null;
  let bestKey = Infinity;
  const consider = (r: Route | null, isPrimary: boolean) => {
    if (!r) return;
    const key = tier(r) * 10 + (isPrimary ? 0 : 1 + KIND_RANK[r.kind]);
    if (key < bestKey) {
      best = r;
      bestKey = key;
    }
  };
  if (primary) consider(parseRoute(primary, ctx), true);
  for (const a of alts) consider(parseRoute(a, ctx), false);
  return best;
}

/** A route's number as shown: "17", "17 Alt", "1 Bus". */
export function routeLabel(r: Route): string {
  return r.variant ? `${r.number} ${r.variant}` : r.number;
}

function canonicalRoute(r: Route): string {
  switch (r.kind) {
    case "I":
      return `I-${routeLabel(r)}`;
    case "US":
      return `US Hwy ${routeLabel(r)}`;
    case "S":
      return `State Hwy ${routeLabel(r)}`;
  }
}

/**
 * A name as filed — `dirp name type dirs`, blanks collapsed, nothing expanded
 * or re-cased — except that a route designation is written one way
 * ("I- 95" → "I-95", "State Highway 9" → "State Hwy 9").
 */
export function displayName(f: Feature, ctx: RouteContext = {}): string {
  const r = parseRoute(f, ctx);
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
    const d = directionalKey(atIndex(words, words.length - 1));
    if (d) {
      dirs = d;
      words.pop();
    }
  }
  if (!type && words.length > 1) {
    const t = streetTypeKey(atIndex(words, words.length - 1));
    if (t) {
      type = t;
      words.pop();
    }
  }
  if (!dirp && words.length > 1) {
    const d = directionalKey(atIndex(words, 0));
    if (d) {
      dirp = d;
      words.shift();
    }
  }
  const core = words.map((w) => ordinalKey(w) ?? w).join(" ");
  return { dirp, core, type, dirs };
}

/**
 * The route a NetRoad is shown as (`netRoadNaming`'s choice): the primary's,
 * else the best alternate's — `chainRoute`. A ferry keeps it too (a ferry
 * filed as State Hwy 148 is CT 148 across the river).
 */
export function shownRoute(
  primary: Feature | null,
  alts: Feature[],
  ctx: RouteContext = {},
): Route | null {
  return chainRoute(primary, alts, ctx);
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
  ctx: RouteContext = {},
): { name: string; alt?: string; lvl: RouteKind } {
  const own = primary ? parseRoute(primary, ctx) : null;
  const route = shownRoute(primary, alts, ctx);
  const named = primary ? displayName(primary, ctx) : "";
  let out: { name: string; alt?: string; lvl: RouteKind };
  if (route && (own || !named)) out = { name: routeLabel(route), lvl: route.kind };
  else if (route) out = { name: named, alt: routeLabel(route), lvl: route.kind };
  else out = { name: named, lvl: "O" };
  if (cls === "ferry") out.lvl = "F";
  return out;
}

/** One route's identity: "S9", "I95", "US1", "S17ALT", "US1BUS". */
export function routeKey(r: Route): string {
  return `${r.kind}${r.number}${r.variant ? r.variant.toUpperCase() : ""}`;
}

/**
 * Every identity a chain carries, for Task 5's limited-access rule: each
 * route it is filed under, primary then alternates in RT4 order, deduplicated
 * (a concurrency like CT 9 + CT 17 gives ["S9", "S17"]); else, for a named
 * chain that is no route, ["N:<folded name>"] ("N:COW HILL RD"); else, for an
 * unnamed chain, [].
 *
 * The rule (topology.ts): an A1 chain ENDS at a node when no other A1 chain at
 * that node shares any identity with it. An unnamed A1 chain ([]) is a
 * wildcard: it shares with every A1 chain, so it neither ends a freeway nor
 * is ended by one.
 */
export function routeIdentities(
  primary: Feature | null,
  alts: Feature[],
  ctx: RouteContext = {},
): string[] {
  const out: string[] = [];
  for (const f of primary ? [primary, ...alts] : alts) {
    const r = parseRoute(f, ctx);
    if (r && !out.includes(routeKey(r))) out.push(routeKey(r));
  }
  if (out.length > 0) return out;
  if (!primary) return [];
  const p = streetParts(primary);
  const name = [p.dirp, p.core, p.type, p.dirs].filter(Boolean).join(" ");
  return name ? [`N:${name}`] : [];
}
