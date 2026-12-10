// Which map layers show, and the words the Layers panel uses for each
// edition. The values are signals the Layers panel (panels/layers.ts) writes
// and the map engine reads; they are saved under prefs "atlas"/"layers"
// through an injected store, so this module loads headless. Pure apart from
// the signals.

import { effect, signal, type Signal } from "../../sdk/std/signal.ts";
import type { JsonValue } from "../../sdk/std/json-value.ts";
import { hasStreetFiles } from "./editions.ts";
import type { HistoryLayer } from "./history/format.ts";
import type { PoiKind } from "./places/format.ts";
import { byteSize } from "../../sdk/std/number-format.ts";

/** How many city labels the map shows: the 97 major cities, those and the
 *  towns, or none. */
export type CityLabels = "major" | "all" | "off";

/** One view of the layer switches: plain values. */
export interface LayerValues {
  /** Interstates and other expressways (TIGER: primary roads). */
  interstates: boolean;
  /** Every other road. */
  highways: boolean;
  /** Ferry routes, dashed. */
  ferries: boolean;
  /** State (and county) borders. */
  stateLines: boolean;
  /** Lakes and rivers. */
  water: boolean;
  cityLabels: CityLabels;
  pins: boolean;
  route: boolean;
  /** The scale bar on the map. */
  scaleBar: boolean;
  /** The terrain overlay's opacity, 0 to 1. */
  terrainOpacity: number;
  /** The Historical Topo overlay's opacity, 0 to 1. */
  topoOpacity: number;
  /** Railways supplied by the road edition. */
  editionRail: boolean;
  /** The history disc's layers (drawn only on a year's map). */
  rail: boolean;
  japanRail: boolean;
  japanStations: boolean;
  japanExpressways: boolean;
  japanMunicipalities: boolean;
  canals: boolean;
  steamboats: boolean;
  historicCounties: boolean;
  formerPlaces: boolean;
  interstatesByYear: boolean;
  /** The Places disc's points of interest (Layers › Points of interest). */
  parks: boolean;
  restAreas: boolean;
  airports: boolean;
  campgrounds: boolean;
  historic: boolean;
  /** The Businesses disc's listings (Layers › Businesses). */
  businesses: boolean;
}

export type LayerVisibility = { [K in keyof LayerValues]: Signal<LayerValues[K]> };

/** Where the switches are saved (prefs "atlas"/"layers" in the app). */
export interface LayerStore {
  get(): JsonValue | null;
  set(value: JsonValue): void;
}

export const DEFAULT_LAYERS: Readonly<LayerValues> = Object.freeze({
  interstates: true,
  highways: true,
  ferries: true,
  stateLines: true,
  water: true,
  cityLabels: "major",
  pins: true,
  route: true,
  scaleBar: true,
  terrainOpacity: 0.6,
  topoOpacity: 0.7,
  editionRail: true,
  rail: true,
  japanRail: true,
  japanStations: true,
  japanExpressways: true,
  japanMunicipalities: true,
  canals: true,
  steamboats: true,
  historicCounties: true,
  formerPlaces: true,
  interstatesByYear: true,
  parks: true,
  restAreas: true,
  airports: true,
  campgrounds: true,
  historic: true,
  businesses: true,
});

const SWITCHES = [
  "interstates",
  "highways",
  "ferries",
  "stateLines",
  "water",
  "pins",
  "route",
  "scaleBar",
  "editionRail",
  "rail",
  "japanRail",
  "japanStations",
  "japanExpressways",
  "japanMunicipalities",
  "canals",
  "steamboats",
  "historicCounties",
  "formerPlaces",
  "interstatesByYear",
  "parks",
  "restAreas",
  "airports",
  "campgrounds",
  "historic",
  "businesses",
] as const;

const isCityLabels = (v: unknown): v is CityLabels => v === "major" || v === "all" || v === "off";

/** The saved switches, each field that is missing or damaged at its default. */
export function loadLayers(store: LayerStore): LayerValues {
  const raw = store.get();
  const rec: { readonly [key: string]: JsonValue } =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as { readonly [key: string]: JsonValue })
      : {};
  const out: LayerValues = { ...DEFAULT_LAYERS };
  for (const k of SWITCHES) {
    const v = rec[k];
    if (typeof v === "boolean") out[k] = v;
  }
  if (isCityLabels(rec["cityLabels"])) out.cityLabels = rec["cityLabels"];
  const o = rec["terrainOpacity"];
  if (typeof o === "number" && Number.isFinite(o)) out.terrainOpacity = Math.max(0, Math.min(1, o));
  const topoOp = rec["topoOpacity"];
  if (typeof topoOp === "number" && Number.isFinite(topoOp))
    out.topoOpacity = Math.max(0, Math.min(1, topoOp));
  return out;
}

/** Signals over the saved switches (defaults without a store). */
export function createLayerVisibility(store?: LayerStore): LayerVisibility {
  const v = store ? loadLayers(store) : { ...DEFAULT_LAYERS };
  return {
    interstates: signal(v.interstates),
    highways: signal(v.highways),
    ferries: signal(v.ferries),
    stateLines: signal(v.stateLines),
    water: signal(v.water),
    cityLabels: signal<CityLabels>(v.cityLabels),
    pins: signal(v.pins),
    route: signal(v.route),
    scaleBar: signal(v.scaleBar),
    terrainOpacity: signal(v.terrainOpacity),
    topoOpacity: signal(v.topoOpacity),
    editionRail: signal(v.editionRail),
    rail: signal(v.rail),
    japanRail: signal(v.japanRail),
    japanStations: signal(v.japanStations),
    japanExpressways: signal(v.japanExpressways),
    japanMunicipalities: signal(v.japanMunicipalities),
    canals: signal(v.canals),
    steamboats: signal(v.steamboats),
    historicCounties: signal(v.historicCounties),
    formerPlaces: signal(v.formerPlaces),
    interstatesByYear: signal(v.interstatesByYear),
    parks: signal(v.parks),
    restAreas: signal(v.restAreas),
    airports: signal(v.airports),
    campgrounds: signal(v.campgrounds),
    historic: signal(v.historic),
    businesses: signal(v.businesses),
  };
}

/** The switches' values now (read tracked, so an effect follows them). */
export function layerValues(layers: LayerVisibility): LayerValues {
  return {
    interstates: layers.interstates.get(),
    highways: layers.highways.get(),
    ferries: layers.ferries.get(),
    stateLines: layers.stateLines.get(),
    water: layers.water.get(),
    cityLabels: layers.cityLabels.get(),
    pins: layers.pins.get(),
    route: layers.route.get(),
    scaleBar: layers.scaleBar.get(),
    terrainOpacity: layers.terrainOpacity.get(),
    topoOpacity: layers.topoOpacity.get(),
    editionRail: layers.editionRail.get(),
    rail: layers.rail.get(),
    japanRail: layers.japanRail.get(),
    japanStations: layers.japanStations.get(),
    japanExpressways: layers.japanExpressways.get(),
    japanMunicipalities: layers.japanMunicipalities.get(),
    canals: layers.canals.get(),
    steamboats: layers.steamboats.get(),
    historicCounties: layers.historicCounties.get(),
    formerPlaces: layers.formerPlaces.get(),
    interstatesByYear: layers.interstatesByYear.get(),
    parks: layers.parks.get(),
    restAreas: layers.restAreas.get(),
    airports: layers.airports.get(),
    campgrounds: layers.campgrounds.get(),
    historic: layers.historic.get(),
    businesses: layers.businesses.get(),
  };
}

/** The history layers (and former places) the switches turn on. */
export function historyLayersOn(v: LayerValues): Set<HistoryLayer | "places"> {
  const on = new Set<HistoryLayer | "places">();
  if (v.rail) on.add("rail");
  if (v.canals) on.add("canal");
  if (v.steamboats) on.add("steamboat");
  if (v.historicCounties) on.add("county");
  if (v.interstatesByYear) on.add("interstate");
  if (v.formerPlaces) on.add("places");
  return on;
}

/** The points of interest the switches turn on (the keys are POI kinds). */
export function poiKindsOn(v: LayerValues): Set<PoiKind> {
  const on = new Set<PoiKind>();
  for (const k of ["parks", "restAreas", "airports", "campgrounds", "historic"] as const)
    if (v[k]) on.add(k);
  return on;
}

/** Saves the switches whenever one changes, for the life of the owner. */
export function persistLayers(layers: LayerVisibility, store: LayerStore): void {
  let first = true;
  effect(() => {
    const v = layerValues(layers);
    // The first run is what was just loaded; nothing changed yet.
    if (first) {
      first = false;
      return;
    }
    store.set({ ...v });
  });
}

/** The highest town rank (0 biggest … 8) labelled at a scale of `scale`
 *  pixels per degree when city labels are "all": the map fills in as it
 *  zooms rather than dotting the whole country at once. */
export function townRankLimit(scale: number): number {
  if (scale < 30) return 3;
  if (scale < 50) return 4;
  if (scale < 90) return 6;
  if (scale < 150) return 7;
  return 8;
}

/** The disc editions whose meta is asked whether it carries routing data:
 *  Detailed and the editions with street files (TIGER, NHPN, DIME). */
export function asksDirections(edition: string): boolean {
  return edition === "atlas-data" || hasStreetFiles(edition);
}

/** Whether a disc's meta.json says it carries routing data: `routing`, an
 *  integer version from 1 (`format` is the disc's layout, "street" for a
 *  TIGER edition, and says nothing about routing). */
export function hasDirectionsData(meta: JsonValue | null | undefined): boolean {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return false;
  const v = (meta as { readonly [key: string]: JsonValue })["routing"];
  return typeof v === "number" && Number.isInteger(v) && v >= 1;
}

/** A download size as the Setup wizard and Settings ▸ Packages say it
 *  ("491 MB", "2.5 GB", decimal units); "…" when not known. */
export function formatBytes(bytes: number): string {
  return bytes > 0 ? byteSize(bytes) : "…";
}

/** What the panel knows about a disc: the package's state and size, and,
 *  once read off an installed disc, whether it has routing data. */
export interface DiscStatus {
  /** Layers recorded by the locally mounted history disc. */
  historyLayers?: readonly string[];
  /** "missing", "current", "stale" or "unavailable" (`packages()`). */
  state: string;
  bytes: number;
  /** Whether the package is published (`packages()`'s `published`): false
   *  when its host says nothing is, null when the host could not be read. */
  published: boolean | null;
  /** Undefined until the disc's meta has been read. */
  directions?: boolean;
  builtFrom?: string;
  /** Why this desktop cannot install it (state "unavailable"). */
  unavailableReason?: string | null;
}

/**
 * Whether a disc may take effect for what is SHOWN: the catalog says it is
 * published (`published === true`), or a disc for it is installed here (any
 * version). A row its host says is unpublished (false), and one whose host
 * could not be read (null) with nothing installed, is skipped, so the
 * edition before it takes effect. A status not known yet (null: the catalog
 * is still being read) counts as published, so nothing changes while it is
 * read. The one lookup the edition in effect and the edition card share
 * (map-choice.ts `PublishedLookup`); what is WRITTEN uses
 * `discPublishedForWrite`.
 */
export function discPublished(status: DiscStatus | null): boolean {
  if (!status) return true;
  return status.published === true || status.state === "current" || status.state === "stale";
}

/** Whether a disc counts as published for what is WRITTEN (a trip's
 *  `edition`): only a known yes. Fails closed on a status not known yet and
 *  on a host that could not be read. */
export function discPublishedForWrite(status: DiscStatus | null): boolean {
  return status !== null && status.published === true;
}
