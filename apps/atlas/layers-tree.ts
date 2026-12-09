// The Layers panel's Map Features tree (plan 2026-11-24-atlas-layers-tree):
// every layer switch, the streamed overlays and city names as one checkbox
// tree, and what a check press means. Pure and headless: the panel
// (panels/layers.ts) supplies the values and the legend pictures, shows the
// nodes in a toolkit Tree, and carries out the `CheckEffect` this returns.
//
// A disc overlay's own on/off folds into its group: a row of a disc shows
// checked only while the overlay is on AND its switch is set (the switches
// all default to on while the overlays default to off). Checking a row of a
// disc that is off turns the overlay on with only the rows checked set.
// Unchecking rows never turns it off: Find's Places and Businesses groups,
// place cards and the elevation profile read the attached disc, so hiding
// the marks must not take those away. A disc that is not
// installed is one grey row, "<name> — not installed": checking it installs
// it (the Setup wizard).

import { treeCheckState, type TreeNode } from "../../sdk/gui/lists.ts";
import { BUSINESS_YEARS, SHOWN_YEARS_AFTER } from "./businesses/format.ts";
import { MODERN_YEAR, POI_KINDS } from "./places/format.ts";
import { POI_MARKS } from "./places/marks.ts";
import { formatBytes, type CityLabels, type DiscStatus, type LayerValues } from "./layers.ts";
import { RAIL_AS_OF, RAIL_LAST_YEAR } from "./timeline.ts";

/** A layer switch the tree shows as a row (city labels are two rows of their own). */
export type SwitchKey = Exclude<keyof LayerValues, "cityLabels" | "terrainOpacity" | "topoOpacity">;

/** The overlay discs (data-source.ts OVERLAY_SOURCES ids). */
export type DiscId =
  | "atlas-terrain"
  | "atlas-topo"
  | "atlas-hydro"
  | "atlas-japan-history"
  | "atlas-history"
  | "atlas-places"
  | "atlas-businesses";

/** A disc's rows: the switches it draws (none: the disc is its own row). */
const DISC_LEAVES: Readonly<Record<DiscId, readonly SwitchKey[]>> = {
  "atlas-terrain": [],
  "atlas-topo": [],
  "atlas-hydro": [],
  "atlas-japan-history": ["japanRail", "japanStations", "japanExpressways", "japanMunicipalities"],
  "atlas-history": [
    "rail",
    "canals",
    "steamboats",
    "historicCounties",
    "formerPlaces",
    "interstatesByYear",
  ],
  "atlas-places": POI_KINDS,
  "atlas-businesses": ["businesses"],
};

/** Each switch's disc, when it has one. */
const DISC_OF: ReadonlyMap<SwitchKey, DiscId> = new Map(
  (Object.keys(DISC_LEAVES) as DiscId[]).flatMap((d) => DISC_LEAVES[d].map((k) => [k, d] as const)),
);

/** An overlay as the panel knows it: whether it is switched on, and its disc. */
export interface OverlayState {
  readonly on: boolean;
  /** Null while the package catalog has not answered. */
  readonly status: DiscStatus | null;
}

/** Everything the tree is built from. */
export interface LayersTreeInput {
  readonly region?: string;
  readonly values: LayerValues;
  readonly overlays: Readonly<Record<DiscId, OverlayState>>;
  /** Pushpins on the map. */
  readonly pins: number;
  /** The map is a year's (History and Businesses draw only there). */
  readonly byYear: boolean;
  /** The year the map draws (Play's or the trip's), null off a year's map. */
  readonly year: number | null;
  /** What the shown edition's roads can mark (map-canvas layerSupport). */
  readonly support: {
    readonly rail?: boolean;
    readonly interstates: boolean;
    readonly ferries: boolean;
  };
  /** A row's legend sample, by row id. */
  readonly legend?: (id: string) => TreeNode["legend"];
}

/** Group ids (the rest are switch keys and disc ids). */
export const GROUP = {
  roads: "g:roads",
  water: "g:water",
  cities: "g:cities",
} as const;

/** The city-name rows. */
const CITIES = "cities";
const TOWNS = "towns";

/** The branches open on a new desktop (the mockup's). */
export const DEFAULT_OPEN: readonly string[] = [GROUP.roads, "atlas-places"];

const DISC_NAMES: Readonly<Record<DiscId, string>> = {
  "atlas-terrain": "Terrain",
  "atlas-topo": "Historical topo",
  "atlas-hydro": "US hydrography",
  "atlas-japan-history": "Japan history",
  "atlas-history": "History",
  "atlas-places": "Places of Interest",
  "atlas-businesses": "Businesses",
};

const installed = (st: DiscStatus | null): boolean =>
  st !== null && (st.state === "current" || st.state === "stale");

/** What a disc's row says when it cannot be installed now. */
function blockedWord(st: DiscStatus | null): string {
  if (st?.state === "unavailable") return "unavailable";
  if (st?.published === false) return "not published yet";
  return "offline";
}

/** Why a disc that is not installed cannot be installed now; null when a
 *  check may install it. */
function installBlocked(st: DiscStatus | null): string | null {
  if (st === null) return "Checking which discs are installed…";
  if (st.state === "unavailable")
    return st.unavailableReason ?? "This disc can't be installed here.";
  if (st.published === false) return "This disc is not published yet.";
  if (st.published === null) return "Can't reach the package host.";
  return null;
}

/** The row of a disc that is not installed (or not known yet). */
function discRow(id: DiscId, st: DiscStatus | null): TreeNode {
  const name = DISC_NAMES[id];
  const blocked = installBlocked(st);
  if (blocked !== null)
    return {
      id,
      label: st === null ? name : `${name} — ${blockedWord(st)}`,
      check: "off",
      checkDisabled: true,
      muted: true,
      tooltip: blocked,
    };
  return {
    id,
    label: `${name} — not installed`,
    check: "off",
    muted: true,
    tooltip: `Check to install the ${name} disc (${formatBytes(st?.bytes ?? 0)}).`,
  };
}

/** A note for an installed disc that has a newer version. */
const staleNote = (st: DiscStatus | null): string | undefined =>
  st?.state === "stale" ? "An update to this disc is available." : undefined;

interface LeafOptions {
  readonly label: string;
  readonly on: boolean;
  readonly why?: string | null;
  readonly tooltip?: string;
}

function leaf(input: LayersTreeInput, id: string, o: LeafOptions): TreeNode {
  const legend = input.legend?.(id);
  const disabled = o.why !== undefined && o.why !== null;
  const tooltip = disabled ? (o.why ?? undefined) : o.tooltip;
  return {
    id,
    label: o.label,
    check: o.on ? "on" : "off",
    ...(disabled ? { checkDisabled: true, muted: true } : {}),
    ...(tooltip ? { tooltip } : {}),
    ...(legend ? { legend } : {}),
  };
}

/** A group over `children`: its check follows theirs — a grey row (a disc
 *  not installed) counts for nothing, and checking the group never installs
 *  it — and it is disabled (with their reason) when every one of them is. */
function group(id: string, label: string, children: TreeNode[], tooltip?: string): TreeNode {
  const all = children.length > 0 && children.every((c) => c.checkDisabled);
  const why = all ? children[0]?.tooltip : tooltip;
  return {
    id,
    label,
    check: treeCheckState(children.filter((c) => !c.muted)),
    children,
    ...(all ? { checkDisabled: true, muted: true } : {}),
    ...(why ? { tooltip: why } : {}),
  };
}

/** A switch of a disc: on only while the overlay is. */
const discOn = (input: LayersTreeInput, key: SwitchKey): boolean => {
  const disc = DISC_OF.get(key);
  return input.values[key] && (disc === undefined || input.overlays[disc].on);
};

/** The Businesses row's label: the listings' year when the map has one. */
export function businessesLabel(year: number | null): string {
  return year === null ? "Businesses" : `Businesses (${String(year)})`;
}

/** The tree's rows, top to bottom. */
export function layersTree(input: LayersTreeInput): TreeNode[] {
  const v = input.values;
  const o = input.overlays;
  const rows: TreeNode[] = [];

  rows.push(
    group(GROUP.roads, "Roads & Borders", [
      leaf(input, "interstates", {
        label: input.region ? "Primary roads" : "Interstates",
        on: v.interstates,
        why: input.support.interstates
          ? null
          : "This edition's roads don't mark Interstates; they all draw as Highways.",
      }),
      leaf(input, "highways", { label: input.region ? "Other roads" : "Highways", on: v.highways }),
      ...(input.support.rail
        ? [leaf(input, "editionRail", { label: "Railways", on: v.editionRail })]
        : []),
      leaf(input, "ferries", {
        label: "Ferries",
        on: v.ferries,
        why: input.support.ferries ? null : "This edition carries no ferry routes.",
      }),
      leaf(input, "stateLines", {
        label: input.region ? "Country borders" : "State lines",
        on: v.stateLines,
      }),
    ]),
  );

  const hydro = o["atlas-hydro"];
  rows.push(
    group(GROUP.water, "Water", [
      leaf(input, "water", { label: "Lakes & rivers", on: v.water }),
      installed(hydro.status)
        ? leaf(input, "atlas-hydro", {
            label: "US hydrography",
            on: hydro.on,
            tooltip: staleNote(hydro.status) ?? "Streams and lakes from the USGS NHD.",
          })
        : discRow("atlas-hydro", hydro.status),
    ]),
  );

  const places = o["atlas-places"];
  if (!installed(places.status)) rows.push(discRow("atlas-places", places.status));
  else {
    const old = input.year !== null && input.year < MODERN_YEAR;
    rows.push(
      group(
        "atlas-places",
        "Places of Interest",
        POI_KINDS.map((kind) =>
          leaf(input, kind, {
            label: POI_MARKS[kind].label,
            on: discOn(input, kind),
            why:
              kind !== "historic" && old
                ? `Points of interest are today's: a map before ${String(MODERN_YEAR)} shows its own landmarks.`
                : null,
          }),
        ),
        staleNote(places.status),
      ),
    );
  }

  const biz = o["atlas-businesses"];
  if (!installed(biz.status)) rows.push(discRow("atlas-businesses", biz.status));
  else {
    const first = BUSINESS_YEARS[0];
    const last = BUSINESS_YEARS[BUSINESS_YEARS.length - 1] ?? first;
    const y = input.year;
    const inRange = y !== null && y >= first && y <= last + SHOWN_YEARS_AFTER;
    rows.push(
      leaf(input, "businesses", {
        label: businessesLabel(input.byYear ? y : null),
        on: discOn(input, "businesses"),
        why: inRange
          ? null
          : `Listings are from ${String(first)}–${String(last)}: choose a year from ${String(first)} to ${String(last + SHOWN_YEARS_AFTER)}.`,
        tooltip: staleNote(biz.status),
      }),
    );
  }

  const history = o["atlas-history"];
  if (!installed(history.status)) rows.push(discRow("atlas-history", history.status));
  else {
    const why = input.byYear ? null : "History layers show on a year's map.";
    const railNote =
      input.year !== null && input.year > RAIL_LAST_YEAR ? RAIL_AS_OF : "Railroads 1830–1916.";
    const h = (key: SwitchKey, label: string, tooltip?: string): TreeNode =>
      leaf(input, key, { label, on: discOn(input, key), why, tooltip });
    rows.push(
      group(
        "atlas-history",
        "History",
        [
          h("rail", "Railroads", railNote),
          h("canals", "Canals"),
          h("steamboats", "Steamboat rivers"),
          h("historicCounties", "Historic counties"),
          h("formerPlaces", "Former places"),
          h("interstatesByYear", "Interstates by year"),
        ],
        staleNote(history.status),
      ),
    );
  }

  if (input.region === "world") {
    const jp = o["atlas-japan-history"];
    rows.push(
      installed(jp.status)
        ? group(
            "atlas-japan-history",
            "Japan history",
            (
              [
                ["rail", "japanRail", "Passenger rail"],
                ["station", "japanStations", "Stations"],
                ["interstate", "japanExpressways", "Expressways"],
                ["county", "japanMunicipalities", "Municipal boundaries"],
              ] as const
            )
              .filter(([layer]) => jp.status?.historyLayers?.includes(layer))
              .map(([, key, label]) => leaf(input, key, { label, on: discOn(input, key) })),
            "MLIT National Land Numerical Information, historical snapshots.",
          )
        : discRow("atlas-japan-history", jp.status),
    );
  }
  const terrain = o["atlas-terrain"];
  rows.push(
    installed(terrain.status)
      ? leaf(input, "atlas-terrain", {
          label: `Terrain (${String(Math.round(v.terrainOpacity * 100))}%)`,
          on: terrain.on,
          tooltip:
            staleNote(terrain.status) ?? "Right-click to change how strongly the terrain shows.",
        })
      : discRow("atlas-terrain", terrain.status),
  );
  const topo = o["atlas-topo"];
  rows.push(
    installed(topo.status)
      ? leaf(input, "atlas-topo", {
          label: `Historical topo (${String(Math.round(v.topoOpacity * 100))}%)`,
          on: topo.on,
          tooltip:
            staleNote(topo.status) ?? "Right-click to change how strongly the topo map shows.",
        })
      : discRow("atlas-topo", topo.status),
  );

  rows.push(
    group(GROUP.cities, "City names", [
      leaf(input, CITIES, { label: "Cities", on: v.cityLabels !== "off" }),
      leaf(input, TOWNS, {
        label: "Towns",
        on: v.cityLabels === "all",
        why: v.cityLabels === "off" ? "Turn on Cities first." : null,
      }),
    ]),
  );
  rows.push(leaf(input, "pins", { label: `Pushpins (${String(input.pins)})`, on: v.pins }));
  rows.push(leaf(input, "route", { label: "Route", on: v.route }));
  rows.push(leaf(input, "scaleBar", { label: "Scale bar", on: v.scaleBar }));
  return rows;
}

/** What a check press does: switches to write, overlays to turn on or off,
 *  and discs to install (the Setup wizard; the overlay comes on with it). */
export interface CheckEffect {
  readonly set: Partial<LayerValues>;
  readonly overlays: ReadonlyMap<DiscId, boolean>;
  readonly install: readonly DiscId[];
}

const isDisc = (id: string): id is DiscId => id in DISC_LEAVES;
const SWITCHES = new Set<string>([
  "interstates",
  "highways",
  "ferries",
  "stateLines",
  "water",
  "pins",
  "route",
  "scaleBar",
  "editionRail",
  ...DISC_OF.keys(),
]);
const isSwitch = (id: string): id is SwitchKey => SWITCHES.has(id);

/** The city labels after checking `ids` to `checked`. */
function cityLabelsAfter(now: CityLabels, ids: ReadonlySet<string>, checked: boolean): CityLabels {
  if (checked) {
    if (ids.has(TOWNS)) return "all";
    if (ids.has(CITIES)) return now === "off" ? "major" : now;
    return now;
  }
  if (ids.has(CITIES)) return "off";
  if (ids.has(TOWNS)) return now === "all" ? "major" : now;
  return now;
}

/**
 * What checking (or unchecking) `ids` means, from the tree's `onCheck`
 * (a leaf's id, or every enabled leaf under a group). `pressed` is the row
 * the user pressed: only a press on a grey row itself installs its disc.
 */
export function applyCheck(
  input: LayersTreeInput,
  ids: readonly string[],
  checked: boolean,
  pressed: string = ids[0] ?? "",
): CheckEffect {
  const set: Partial<LayerValues> = {};
  const overlays = new Map<DiscId, boolean>();
  const install: DiscId[] = [];
  const picked = new Set(ids);

  const city = cityLabelsAfter(input.values.cityLabels, picked, checked);
  if (city !== input.values.cityLabels) set.cityLabels = city;

  // A disc's switches, by disc.
  const byDisc = new Map<DiscId, SwitchKey[]>();
  for (const id of ids) {
    if (isDisc(id)) {
      const st = input.overlays[id].status;
      if (!installed(st)) {
        if (checked && id === pressed && installBlocked(st) === null) install.push(id);
      } else if (DISC_LEAVES[id].length === 0) {
        if (input.overlays[id].on !== checked) overlays.set(id, checked);
      }
      continue;
    }
    if (!isSwitch(id)) continue;
    const disc = DISC_OF.get(id);
    if (disc === undefined) {
      set[id] = checked;
      continue;
    }
    const list = byDisc.get(disc) ?? [];
    list.push(id);
    byDisc.set(disc, list);
  }

  // Rows that cannot be checked now (a modern POI on an old map) keep their
  // switch as it is, whatever happens to the rest of their disc.
  const disabled = new Set<string>();
  const walk = (nodes: readonly TreeNode[]): void => {
    for (const n of nodes) {
      if (n.checkDisabled) disabled.add(n.id);
      if (n.children) walk(n.children);
    }
  };
  if (byDisc.size > 0) walk(layersTree(input));

  for (const [disc, keys] of byDisc) {
    const on = input.overlays[disc].on;
    const leaves = DISC_LEAVES[disc];
    if (checked) {
      // An overlay that was off shows only what was just checked.
      if (!on) {
        for (const k of leaves) if (!disabled.has(k)) set[k] = keys.includes(k);
      } else for (const k of keys) set[k] = true;
      if (!on) overlays.set(disc, true);
    } else {
      // The overlay stays attached (Find and the place cards read it).
      for (const k of keys) set[k] = false;
    }
  }
  return { set, overlays, install };
}
