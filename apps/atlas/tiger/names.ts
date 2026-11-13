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
//       ("State Hwy S-10-123", numbered S-county-road).
// A trailing variant — "(Alt)" (2000/2006 "State Highway 17 (Alt)"), "Alt",
// "(Bus)", "Business", "Byp", "(Bypass)", "(Scenic)", "Truck", "Spur", "Loop",
// "Link" — keeps the route as a road of its own: identity S17ALT or
// US1BUS, shown "17 Alt", "1 Bus" (`VARIANTS`). A connector ("I-95
// Connector") is a road of its own name, not a variant of the route.
// A bare "Route 80" (1992) names no kind and stays unmatched.
// Pure and headless.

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

/** How a variant is filed (lower case) → as shown. */
export const VARIANTS: Readonly<Record<string, RouteVariant>> = {
  alt: "Alt",
  alternate: "Alt",
  bus: "Bus",
  business: "Bus",
  "bus rte": "Bus",
  "business route": "Bus",
  byp: "Byp",
  bypass: "Byp",
  scenic: "Scenic",
  truck: "Truck",
  trk: "Truck",
  spur: "Spur",
  loop: "Loop",
  link: "Link",
};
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

const VARIANT_WORDS = Object.keys(VARIANTS)
  .sort((a, b) => b.length - a.length)
  .map((w) => w.replace(" ", " ?"))
  .join("|");
const VARIANT = String.raw`(?: ?\((${VARIANT_WORDS})\)| (${VARIANT_WORDS}))?`;
const NUM = String.raw`(\d+[A-Z]?)${VARIANT}`;
/** A state route's number: also South Carolina's secondary "S-10-123". */
const STATE_NUM = String.raw`(\d+[A-Z]?|S-\d+(?:-\d+)?)${VARIANT}`;
/** A state's name or postal code ("Co" is County's abbreviation in TIGER, never Colorado's). */
const STATE_WORD = [...Object.keys(STATE_ABBR), ...Object.values(STATE_ABBR)]
  .filter((w) => w !== "CO")
  .sort((a, b) => b.length - a.length)
  .join("|");
const ROUTE_PATTERNS: readonly (readonly [RegExp, Route["kind"]])[] = [
  [new RegExp(String.raw`^I-? ?${NUM}$`, "i"), "I"],
  [new RegExp(String.raw`^Interstate (?:Hwy |Highway )?${NUM}$`, "i"), "I"],
  [new RegExp(String.raw`^(?:US|U S|United States) (?:Hwy|Highway|Rte|Route) ${NUM}$`, "i"), "US"],
  [new RegExp(String.raw`^State (?:Hwy|Highway|Rte|Route|Rd|Road) ${STATE_NUM}$`, "i"), "S"],
  [new RegExp(String.raw`^St (?:Rte|Hwy) ${STATE_NUM}$`, "i"), "S"],
  [
    new RegExp(
      String.raw`^(?:${STATE_WORD}) (?:State )?(?:Hwy|Highway|Rte|Route) ${STATE_NUM}$`,
      "i",
    ),
    "S",
  ],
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
    if (m) {
      const r: Route = { kind, number: m[1]!.toUpperCase() };
      const v = m[2] ?? m[3];
      if (v) r.variant = VARIANTS[v.toLowerCase().replace(/\s+/g, " ")]!;
      return r;
    }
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
 * The route a NetRoad is shown as (`netRoadNaming`'s choice): the primary's,
 * else the best alternate's — `chainRoute`. A ferry keeps it too (a ferry
 * filed as State Hwy 148 is CT 148 across the river).
 */
export function shownRoute(primary: Feature | null, alts: Feature[]): Route | null {
  return chainRoute(primary, alts);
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
  const route = shownRoute(primary, alts);
  const named = primary ? displayName(primary) : "";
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
export function routeIdentities(primary: Feature | null, alts: Feature[]): string[] {
  const out: string[] = [];
  for (const f of primary ? [primary, ...alts] : alts) {
    const r = parseRoute(f);
    if (r && !out.includes(routeKey(r))) out.push(routeKey(r));
  }
  if (out.length > 0) return out;
  if (!primary) return [];
  const p = streetParts(primary);
  const name = [p.dirp, p.core, p.type, p.dirs].filter(Boolean).join(" ");
  return name ? [`N:${name}`] : [];
}
