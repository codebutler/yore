// Atlas data source — resolves the map dataset the renderer draws, from one of:
//
//   • the vendored base map (./us.json) — instant, offline, always available.
//   • an optional "edition" disc (issue #288), when installed — a sharded,
//     higher-resolution US map mounted read-only at /Discs/Atlas Data <name>.
//     Editions are the throwback shelf: the Natural Earth "Detailed" disc plus
//     the vintage TIGER/Line annual editions (the years are catalog.ts's
//     EDITIONS). Each layer is a gzipped JSON shard (built by scripts/build-atlas-data-iso.mjs and
//     scripts/atlas/build-tiger-edition.mjs); meta.json lists which layers exist.
//
// Every backing returns the SAME shape the renderer consumes, so the app is
// agnostic to which is active (it reads `.detailed` / `.edition` only for UI):
//   { bbox, states:[{rings}], lakes:[{rings}], roads:[{pts,cls?}],
//     cities:[{lon,lat,name,pop,state?,cap?}],
//     counties?:[{...}], secondaryRoads?:[{pts,cls?}],
//     detailed: boolean, source: "disc" | "base", edition: string }
//
// Edition installs are OPTIONAL and user-driven (the Layers panel →
// loadEdition runs the Setup wizard on demand); launching Atlas never forces one.

import { worldCities } from "./world-cities.ts";
import { ensureDisc, packages } from "../../sdk/system/packages.ts";
import { CancelError } from "../../sdk/system/packages/cancel.ts";
import { readMaybeGzText } from "../../sdk/system/packages/gz.ts";
import { readBlob, stat as vfsStat, isEjectable, appDataFolder } from "../../sdk/system/files.ts";
import { openTiledSource, TiledSource } from "./tiled-source.ts";
import { openStreetSource, type StreetSource } from "./street-source.ts";
import { openHistorySource, type HistorySource } from "./history-source.ts";
import { openPlacesSource, type PlacesSource } from "./places-source.ts";
import { openBusinessesSource, type BusinessesSource } from "./businesses-source.ts";
import { openTopoSource, type TopoSource } from "./topo-source.ts";
import { parseBusinessesMeta } from "./businesses/format.ts";
import { discIdentityOf, pickOverlay } from "./overlay-merge.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import { readSetting, writeSetting } from "../../sdk/system/prefs/storage.ts";
import type { JsonValue } from "../../sdk/std/json-value.ts";
import type { CatalogRow } from "./disc-status.ts";
import { hasDirectionsData } from "./layers.ts";
import {
  editionRoutes,
  editionById,
  type AtlasRegion,
  isRetiredDisc,
  RetiredDiscError,
  tigerMeta,
  type TigerMeta,
} from "./editions.ts";
import { tigerFilesOf, type TigerFiles } from "./tiger-files.ts";
import { isRegionalMap, NO_ROADS, REGIONS, ROAD_ROWS } from "./catalog.ts";
import {
  choiceFromEdition,
  defaultChoice,
  parseChoice,
  shownEdition,
  type MapChoice,
  type PublishedLookup,
} from "./map-choice.ts";
import type { EditionData } from "./route-client.ts";
import { parse } from "../../sdk/std/json.ts";
import {
  ringGeometries,
  roadGeometries,
  cityGeometries,
  mapBounds,
  mapMetadata,
  layerFlags,
  tilePath,
  baseMap,
  worldLayer,
  type RingGeom,
  type RoadGeom,
  type CityGeom,
  type TownGeom,
  type WorldLayer,
  type BaseMapJson,
} from "./dataset-json.ts";

export { CancelError, RetiredDiscError };

// ---- layer-source catalog ---------------------------------------------------
// ONE declarative catalog of every map data source, in Layers panel order. This is the
// extension point for future datasets (another country's roads, another
// region's hydrography): add a row here + a package in sdk/system/packages/internal/registry.js
// + a build script — no renderer or panel changes.
//
// Two kinds of row:
//   • group:"roads" — the road+city network source. Mutually exclusive (a radio
//     group): each supplies a complete network for its region, and drawing two
//     at once would double-stroke the same roads. Land/water is NOT part of
//     this choice — it's always the shared base/world/overlay layers. The
//     `builtin:true` row is the vendored us.json highways (no disc).
//   • overlay:true — composable, independently toggleable streamed layers. Each
//     declares the layer types it `provides` (land / water / rivers); catalog
//     order is coarse→fine, and per layer type the renderer lets the finest
//     loaded provider win (see draw() in index.js). `region` is descriptive
//     metadata (labels), not a filter — geometry bounds itself.
/** A Layers road row: one of the mutually exclusive road sources. */
export interface RoadSource {
  id: string;
  group: "roads";
  label: string;
  sub: string;
  builtin?: true;
  overlay?: never;
}
/** A Layers overlay row: a composable streamed layer. */
export const JAPAN_VOLUME = "/Atlas Japan";
export const JAPAN_BOUNDARIES = "atlas-japan-boundaries";

/** A Filer-mounted owner build can contain boundaries, transport, or both. */
export async function japanHistoryStatus(boundaries: CatalogRow | undefined) {
  const row = { id: "atlas-japan-history", published: false, bytes: 0 };
  if (isEjectable(JAPAN_VOLUME)) {
    try {
      const meta = mapMetadata(await readShard(JAPAN_VOLUME, "/meta.json"));
      const layers = mapMetadata(meta.history).layers;
      if (
        meta.format === "history" &&
        Array.isArray(layers) &&
        layers.every((l): l is string => typeof l === "string")
      )
        return { ...row, state: "current", historyLayers: layers, unavailableReason: null };
    } catch (err) {
      console.warn("atlas: could not read the mounted Japan disc", err);
    }
    return {
      ...row,
      state: "unavailable",
      unavailableReason: "The mounted volume has no readable Japan history metadata.",
    };
  }
  if (boundaries) return { ...boundaries, id: row.id, historyLayers: ["county"] };
  return { ...row, state: "unavailable", unavailableReason: "Open the Atlas Japan ISO in Filer." };
}

export interface OverlaySource {
  mountedVolume?: string;
  packageId?: string;
  id: string;
  overlay: true;
  label: string;
  sub: string;
  region: string;
  provides: string[];
  group?: never;
}
/** One Layers row: a road source or an overlay. */
export type LayerSource = RoadSource | OverlaySource;
export const LAYER_SOURCES: LayerSource[] = [
  // The road rows come from the edition catalog (catalog.ts ROAD_ROWS).
  ...ROAD_ROWS.map((r): RoadSource => ({ ...r, group: "roads" })),
  {
    id: "atlas-terrain",
    overlay: true,
    label: "Detailed terrain",
    sub: "Natural Earth",
    region: "Worldwide",
    provides: ["land", "water", "rivers"],
  },
  {
    id: "atlas-topo",
    overlay: true,
    label: "Historical topo",
    sub: "USGS HTMC 1:250,000",
    region: "United States",
    provides: ["topo"],
  },
  {
    id: "atlas-hydro",
    overlay: true,
    label: "US hydrography",
    sub: "USGS NHD",
    region: "United States",
    provides: ["water", "rivers"],
  },
  {
    id: "atlas-japan-history",
    mountedVolume: JAPAN_VOLUME,
    packageId: JAPAN_BOUNDARIES,
    overlay: true,
    label: "Japan history",
    sub: "MLIT N03 · N05 · N06",
    region: "Japan",
    provides: ["history"],
  },
  {
    id: "atlas-history",
    overlay: true,
    label: "History",
    sub: "Atack · Newberry · GNIS · PR-511",
    region: "United States",
    provides: ["history"],
  },
  {
    id: "atlas-places",
    overlay: true,
    label: "Places",
    sub: "GNIS · Census · NRHP · Parks · ETOPO1",
    region: "United States",
    provides: ["places"],
  },
  {
    id: "atlas-businesses",
    overlay: true,
    label: "Businesses",
    sub: "Phone directories, 1995–2002",
    region: "United States",
    provides: ["businesses"],
  },
];
export const ROAD_SOURCES = LAYER_SOURCES.filter((s): s is RoadSource => s.group === "roads");
export const OVERLAY_SOURCES = LAYER_SOURCES.filter((s): s is OverlaySource => s.overlay === true);

// The user's map choice, remembered across launches as JSON. The legacy
// `yore.atlas.edition` (an edition id) is read as a fallback and never written.
const MAP_KEY = "yore.atlas.map";
const LEGACY_EDITION_KEY = "yore.atlas.edition";

/** The user's map choice: the pref, else the legacy edition pref read as a
 *  choice, else the default. */
export function getMapChoice(): MapChoice {
  const raw = readSetting(MAP_KEY);
  if (raw) {
    try {
      const choice = parseChoice(JSON.parse(raw));
      if (choice) return choice;
    } catch {
      /* a damaged pref: fall through */
    }
  }
  const legacy = readSetting(LEGACY_EDITION_KEY);
  if (legacy) return choiceFromEdition(legacy, defaultChoice().year);
  return defaultChoice();
}

/** Remembers the user's map choice (their pick in Layers). */
export function setMapChoice(c: MapChoice): void {
  writeSetting(MAP_KEY, JSON.stringify(c));
}

// STOPGAP: the packages service keeps installed discs in its data folder
// (sdk/system/packages/internal/discs.ts). Asking whether a disc is installed
// wants a public packages seam; until one exists this mirrors its lookup.
const isoPathOf = (id: string) => `${appDataFolder("packages")}/Discs/${id}.iso`;

/** Is a given edition's disc already installed? */
export async function editionInstalled(id: string) {
  return !!(await vfsStat(isoPathOf(id)));
}

/**
 * An installed disc's meta.json, read off its mount (the Layers panel asks
 * whether it carries routing data). Call it only for a disc whose installed
 * version is current: ensureDisc on a missing or stale one opens the Setup
 * wizard.
 */
export async function discMeta(id: string): Promise<unknown> {
  const base = await ensureDisc(id);
  return readShard(base, "/meta.json");
}

/** Where a disc keeps its routing roads (scripts/build-atlas-data-iso.mjs). */
const ROUTING_SHARD = "/roads/routing.json";

/** A TIGER disc's files off its mount, as meta.json's `tiger` member names them. */
async function tigerFilesAt(base: string, t: TigerMeta, id: string): Promise<TigerFiles> {
  const baseMount = t.delta ? await ensureDisc(t.delta.base) : null;
  const files = await tigerFilesOf(
    t,
    (path) => readBlob(`${base}${path}`),
    baseMount ? (path) => readBlob(`${baseMount}${path}`) : undefined,
  );
  const iso = await vfsStat(isoPathOf(id));
  const baseIso = t.delta ? await vfsStat(isoPathOf(t.delta.base)) : null;
  if (iso && baseIso && t.delta) {
    return {
      ...files,
      identity: `${discIdentityOf(id, iso)}+${discIdentityOf(t.delta.base, baseIso)}`,
    };
  }
  return iso ? { ...files, identity: discIdentityOf(id, iso) } : files;
}

/**
 * What the route worker routes an edition on (route-client.ts EditionData),
 * decided by the disc's own meta.json: a `tiger` member makes it a TIGER
 * disc's files, else Detailed's routing roads; null when the disc has no
 * routing data. An edition that never routes (the 1980 city maps) sends its
 * street files all the same, for Find and addresses: the worker plans
 * nothing on it.
 */
export async function editionData(id: string): Promise<EditionData> {
  const base = await ensureDisc(id);
  const meta = await readShard(base, "/meta.json");
  if (isRetiredDisc(id, meta)) throw new RetiredDiscError(id);
  const header = mapMetadata(meta);
  if (header.format === "transport")
    return {
      kind: "places",
      places: await readBlob(base + "/cities.json.gz"),
      bbox: mapBounds(header.bbox),
    };
  if (!editionRoutes(id)) {
    const t = tigerMeta(meta);
    return t ? { kind: "tiger", files: await tigerFilesAt(base, t, id) } : null;
  }
  if (!hasDirectionsData(meta)) return null;
  const t = tigerMeta(meta);
  if (t) return { kind: "tiger", files: await tigerFilesAt(base, t, id) };
  return { kind: "ne", roads: await readBlob(`${base}${ROUTING_SHARD}`) };
}

// meta.layers key → shard path on the disc.
const SHARD_PATHS = {
  states: "/geometry/states.json",
  counties: "/geometry/counties.json",
  lakes: "/water/lakes.json",
  roads: "/roads/primary.json",
  secondaryRoads: "/roads/secondary.json",
  cities: "/places/cities.json",
};

// Read + inflate a gzipped JSON shard off the mounted disc. `path` is rooted
// ("/meta.json", "/geometry/states.json"), so it joins to `base` directly.
async function readShard(base: string, path: string): Promise<JsonValue> {
  const blob = await readBlob(`${base}${path}`);
  return parse(await readMaybeGzText(blob));
}

export const CSHAPES_VOLUME = "/Atlas CShapes";

export interface PoliticalMap {
  year: number;
  countries: RingGeom[];
  capitals: CityGeom[];
}

export async function politicalMap(volume: string, year: number): Promise<PoliticalMap | null> {
  if (year < 1886 || year > 2019) return null;
  const data = mapMetadata(await readShard(volume, `/${String(year)}.json.gz`));
  return {
    year,
    countries: ringGeometries(data.countries),
    capitals: cityGeometries(data.capitals),
  };
}

interface OverlayRecord {
  id: string;
  provides: string[];
  /** The disc it was opened on (overlay-merge.ts `discIdentityOf`): a later load reuses `src` only for this disc. */
  disc: string;
  src: TiledSource | HistorySource | PlacesSource | BusinessesSource | TopoSource;
}

// The shape every backing (disc/base/tiled) resolves to — see the file header
// comment for the field list the renderer consumes.
type AtlasDataset = {
  region?: AtlasRegion;
  bbox: [number, number, number, number];
  detailed: boolean;
  source: string;
  edition: string;
  states: RingGeom[];
  lakes: RingGeom[];
  roads: RoadGeom[];
  cities: CityGeom[];
  towns?: TownGeom[];
  counties?: RingGeom[];
  secondaryRoads?: RoadGeom[];
  world?: WorldLayer;
  boundaryTiles?: TiledSource;
  railTiles?: TiledSource;
  annotationTiles?: TiledSource;
  tiled?: StreetSource | TiledSource;
  overlays?: OverlayRecord[];
};

// Load the dataset off a mounted disc. `base` is the mount path; only the layers
// meta declares are fetched.
async function loadFromDisc(base: string, editionId: string): Promise<AtlasDataset> {
  const raw = await readShard(base, "/meta.json");
  // A TIGER disc in the retired pmtiles layout (an install the channel's
  // street version has not replaced yet, say offline): stale, never read.
  if (isRetiredDisc(editionId, raw)) throw new RetiredDiscError(editionId);
  const meta = mapMetadata(raw);
  // TIGER editions stream their roads from streets.bin instead of whole-array
  // JSON shards (the national street networks are far too dense to load whole).
  if (meta.format === "transport") {
    const region = editionById(editionId)?.region;
    if (!region) throw new Error("Transport disc requires a region");
    const land = await loadBase();
    return {
      bbox: mapBounds(meta.bbox),
      region,
      detailed: true,
      source: "disc",
      edition: editionId,
      world: land.world,
      states: [],
      lakes: [],
      roads: [],
      cities: [],
      tiled: await openTiledSource(await readBlob(base + "/transport.pmtiles")),
    };
  }
  if (meta.format === "street" || meta.format === "street-delta")
    return loadStreetDisc(base, meta, editionId);
  const layers = layerFlags(meta.layers);
  const ds: AtlasDataset = {
    bbox: mapBounds(meta.bbox),
    detailed: true,
    source: "disc",
    edition: editionId,
    states: layers.states ? ringGeometries(await readShard(base, SHARD_PATHS.states)) : [],
    lakes: layers.lakes ? ringGeometries(await readShard(base, SHARD_PATHS.lakes)) : [],
    roads: layers.roads ? roadGeometries(await readShard(base, SHARD_PATHS.roads)) : [],
    cities: layers.cities ? cityGeometries(await readShard(base, SHARD_PATHS.cities)) : [],
  };
  if (layers.counties) ds.counties = ringGeometries(await readShard(base, SHARD_PATHS.counties));
  if (layers.secondaryRoads)
    ds.secondaryRoads = roadGeometries(await readShard(base, SHARD_PATHS.secondaryRoads));
  // City labels "All" adds the built-in towns on every edition.
  ds.towns = (await loadBase()).towns;
  return ds;
}

// Load a street-format TIGER edition (streets.bin + lines.bin): its roads
// are drawn by a street worker (street-source.ts) that owns the disc's
// Blobs; the land context is the vendored base map's, so the streets draw on
// a real coastline (the initial view fits its CONUS bbox).
// `localStorage["yore.atlas.streetDebug"]="1"` logs each answer's reads
// (`[atlas-street]`).
async function loadStreetDisc(
  base: string,
  meta: Record<string, unknown>,
  editionId: string,
): Promise<AtlasDataset> {
  const t = tigerMeta(meta as JsonValue);
  if (!t) throw new Error(`atlas: ${editionId} has no street files`);
  const files = await tigerFilesAt(base, t, editionId);
  const land = await loadBase();
  const tiled = await openStreetSource(
    {
      streets: files.streets,
      ...(files.streetsDelta ? { streetsDelta: files.streetsDelta } : {}),
      lines: files.lines,
      places: files.places,
      classes: files.classes,
      labelRoads: !!t.streetNames,
    },
    editionId,
    undefined,
    { debug: storage.getBool("yore.atlas.streetDebug") },
  );
  const region = editionById(editionId)?.region;
  const hasTerritories = t.states.some((st) => Number(st) >= 60);
  return {
    // Keep the national overview for existing discs. A disc with territory roads
    // extends beyond it, so Home fits the bounds recorded by its builder.
    bbox: region || hasTerritories ? mapBounds(meta.bbox) : land.bbox,
    ...(region ? { region } : {}),
    ...((region || hasTerritories) && land.world ? { world: land.world } : {}),
    ...(meta.editionRail === true
      ? { railTiles: await openTiledSource(await readBlob(base + "/rail.pmtiles")) }
      : {}),
    ...(meta.placedAnnotations === true
      ? { annotationTiles: await openTiledSource(await readBlob(base + "/annotations.pmtiles")) }
      : {}),
    ...(meta.communeBoundaries === true
      ? { boundaryTiles: await openTiledSource(await readBlob(base + "/boundaries.pmtiles")) }
      : {}),
    states: land.states,
    lakes: land.lakes,
    towns: land.towns,
    roads: [],
    cities: region ? await worldCities() : [],
    tiled,
    detailed: true,
    source: "disc",
    edition: editionId,
  };
}

// The vendored base map. Immutable once loaded, so caching the fetch is safe.
// world.json is the simple global boundaries layer (land/borders/lakes/rivers,
// whole planet, ~255KB); us.json is the US states/roads/cities detail. Both are
// bundled, always loaded, and merged into one dataset the renderer draws.
let basePromise: Promise<BaseMapJson> | null = null;
let worldPromise: Promise<WorldLayer | null> | null = null;
export async function loadBase(): Promise<AtlasDataset> {
  if (!basePromise) {
    basePromise = fetch(new URL("./us.json", import.meta.url))
      .then(async (r) => {
        const value: unknown = await r.json();
        return baseMap(value);
      })
      .catch((err: unknown) => {
        basePromise = null; // allow retry on next launch
        throw err;
      });
  }
  if (!worldPromise) {
    // The global backdrop is nice-to-have — if it fails to load the US base map
    // still renders, so swallow the error rather than failing the whole app.
    worldPromise = fetch(new URL("./world.json", import.meta.url))
      .then(async (r) => {
        const value: unknown = await r.json();
        return worldLayer(value);
      })
      .catch(() => null);
  }
  const [b, world, cities] = await Promise.all([basePromise, worldPromise, worldCities()]);
  return {
    ...b,
    cities: [...b.cities, ...cities],
    world: world ?? undefined,
    detailed: false,
    source: "base",
    edition: "base",
  };
}

// ---- streamed overlays (optional disc addons) -------------------------------
// Generic machinery for every OVERLAY_SOURCES row: composable layers streamed
// from a disc and attached to whatever road edition is active, drawn in place
// of the simple world.json backdrop where their tiles have loaded. A disc's
// meta.tiles names its PMTiles; the decoder yields whichever layer buckets
// (land/water/rivers) the archive carries, matching the row's `provides`.
// Attached overlays live on ds.overlays: [{ id, provides, src }] in catalog
// (coarse→fine) order. All state is keyed by catalog id — nothing per-overlay
// is hardcoded, so a new overlay is only a catalog row.
const overlayKey = (id: string) => `yore.atlas.overlay.${id}`;
const overlayOf = (id: string) => OVERLAY_SOURCES.find((o) => o.id === id);

export function overlayEnabled(id: string) {
  return readSetting(overlayKey(id)) === "1";
}
function setOverlayEnabled(id: string, on: boolean) {
  writeSetting(overlayKey(id), on ? "1" : "0");
}
/** The installed disc's identity (package, installed version, stored .iso), or null when none is installed. */
async function overlayIdentity(id: string): Promise<string | null> {
  const overlay = overlayOf(id);
  const volume = overlay?.mountedVolume;
  const local = volume && isEjectable(volume);
  const backing = local ? volume : (overlay?.packageId ?? id);
  const file = await vfsStat(local ? volume + "/history.bin" : isoPathOf(backing));
  return file ? discIdentityOf(backing, file) : null;
}

// Open an overlay's disc (instant when already installed; ensureDisc runs
// the Setup wizard otherwise): the history disc (meta.format "history") as a
// HistorySource with its own worker, the Places disc (meta.format "places")
// as a PlacesSource with its own, any other as a streaming TiledSource.
// `localStorage["yore.atlas.historyDebug"]="1"` logs the history source's
// views, cell decodes, year filter passes and respawns (`[atlas-history]`).
async function openOverlaySource(
  id: string,
): Promise<TiledSource | HistorySource | PlacesSource | BusinessesSource | TopoSource> {
  const overlay = overlayOf(id);
  const volume = overlay?.mountedVolume;
  const base = volume && isEjectable(volume) ? volume : await ensureDisc(overlay?.packageId ?? id);
  const meta = mapMetadata(await readShard(base, "/meta.json"));
  if (meta.format === "history") {
    const h = mapMetadata(meta.history);
    const at = (path: unknown, what: string): Promise<Blob> => {
      if (typeof path !== "string" || path === "")
        throw new TypeError(`atlas: ${id} meta.history has no ${what}`);
      return readBlob(`${base}/${path.replace(/^\/+/, "")}`);
    };
    const [history, places] = await Promise.all([at(h.file, "file"), at(h.places, "places")]);
    return openHistorySource({ history, places }, undefined, {
      debug: storage.getBool("yore.atlas.historyDebug"),
    });
  }
  if (meta.format === "places") {
    const p = mapMetadata(meta.places);
    const at = (path: unknown, what: string): Promise<Blob> => {
      if (typeof path !== "string" || path === "")
        throw new TypeError(`atlas: ${id} meta.places has no ${what}`);
      return readBlob(`${base}/${path.replace(/^\/+/, "")}`);
    };
    const [features, elevation, parks] = await Promise.all([
      at(p.file, "file"),
      at(p.elevation, "elevation"),
      typeof p.parks === "string" && p.parks !== ""
        ? at(p.parks, "parks")
        : Promise.resolve(undefined),
    ]);
    // `localStorage["yore.atlas.placesDebug"]="1"` logs the worker's requests (`[atlas-places]`).
    return openPlacesSource(
      { features, elevation, ...(parks ? { parks } : {}) },
      storage.getBool("yore.atlas.placesDebug"),
    );
  }
  if (meta.format === "businesses") {
    const b = parseBusinessesMeta(meta.businesses);
    const tiles = await readBlob(`${base}/${b.tiles.replace(/^\/+/, "")}`);
    // `localStorage["yore.atlas.businessesDebug"]="1"` logs the worker's requests (`[atlas-businesses]`).
    return openBusinessesSource(tiles, b, storage.getBool("yore.atlas.businessesDebug"));
  }
  if (meta.format === "topo") {
    const t = mapMetadata(meta.topo);
    const path = t.file;
    if (typeof path !== "string" || path === "") {
      throw new TypeError(`atlas: ${id} meta.topo has no file`);
    }
    const tiles = await readBlob(`${base}/${path.replace(/^\/+/, "")}`);
    // `localStorage["yore.atlas.topoDebug"]="1"` logs the worker's requests (`[atlas-topo]`).
    return openTopoSource({ tiles }, storage.getBool("yore.atlas.topoDebug"));
  }
  const blob = await readBlob(`${base}${tilePath(meta.tiles, "/terrain.pmtiles")}`);
  return openTiledSource(blob);
}

/** An overlay the map already shows, by id: a new dataset takes its source
 *  instead of opening the disc again (the map engine owns its lifetime). */
export type ReuseOverlay = (id: string) => OverlayRecord | undefined;

// Attach every enabled+installed overlay to a dataset — silent no-op for ones
// that aren't (never triggers an install/wizard). The record `reuse` returns
// is attached as it is only when its source is alive and was opened on the
// disc installed now (overlay-merge.ts `pickOverlay`); else the disc is
// opened afresh, and a disc no longer installed is skipped.
async function attachOverlays(ds: AtlasDataset, reuse?: ReuseOverlay): Promise<AtlasDataset> {
  ds.overlays = [];
  for (const o of OVERLAY_SOURCES) {
    if (!overlayEnabled(o.id) || (o.mountedVolume && ds.region !== "world")) continue;
    const disc = await overlayIdentity(o.id);
    const kept = reuse?.(o.id);
    const pick = pickOverlay(kept, disc);
    if (pick === "skip" || disc === null) continue;
    if (pick === "reuse" && kept) {
      ds.overlays.push(kept);
      continue;
    }
    try {
      ds.overlays.push({
        id: o.id,
        provides: o.provides,
        disc,
        src: await openOverlaySource(o.id),
      });
    } catch (err) {
      console.warn(`atlas: ${o.id} overlay failed to load`, err);
    }
  }
  return ds;
}

/**
 * User-driven install+enable of an overlay (Setup wizard if needed) → the
 * { id, provides, src } record for the caller to splice into the live
 * dataset's overlays (catalog order). Rejects with CancelError on cancel.
 */
export async function installOverlay(id: string) {
  const o = overlayOf(id);
  if (!o) throw new Error(`atlas: unknown overlay "${id}"`);
  const src = await openOverlaySource(id);
  setOverlayEnabled(id, true);
  return { id, provides: o.provides, disc: (await overlayIdentity(id)) ?? id, src };
}
export function disableOverlay(id: string) {
  setOverlayEnabled(id, false);
}

/**
 * Load the dataset for the active edition on launch, WITHOUT triggering any
 * install: the map the remembered choice shows (its latest installed, current
 * edition at or before the year — instant, offline mount; the road-less map
 * when there is none), else the base map. A corrupt/unreadable disc also falls back.
 * The terrain overlay is attached if the user previously enabled it.
 */
export async function loadActive(published: PublishedLookup) {
  // The amended rule: the latest installed, current edition at or before the
  // year (a stale disc would open Setup on mount), else no roads.
  const current = await currentEditions();
  const choice = getMapChoice();
  const id = shownEdition(choice, (e) => current.has(e), published);
  // A year never falls back to the built-in highways: a disc that cannot be
  // read leaves it road-less (Detailed falls back to the built-in map).
  const fallback = () => (choice.map === "year" ? loadRoadless(choice.region) : loadBase());
  let ds;
  if (id === NO_ROADS) ds = await loadRoadless(choice.region);
  else if (id !== "base" && (await editionInstalled(id))) {
    try {
      const base = await ensureDisc(id); // already installed → instant mount
      ds = await loadFromDisc(base, id);
    } catch {
      ds = await fallback();
    }
  } else {
    ds = await (id === "base" ? loadBase() : fallback());
  }
  return attachOverlays(ds);
}

/**
 * The road-less map (NO_ROADS, ruling 2): the built-in land, water and state
 * lines with no roads, no cities and no towns — a year with no installed
 * edition at or before it. Find still searches the built-in places (the
 * route worker's index), but nothing is drawn to plan on.
 */
export async function loadRoadless(region?: AtlasRegion): Promise<AtlasDataset> {
  const { secondaryRoads: _secondary, ...land } = await loadBase();
  if (isRegionalMap(region))
    return {
      ...land,
      region,
      bbox: [...REGIONS[region].bounds],
      roads: [],
      towns: [],
      cities: await worldCities(),
      edition: NO_ROADS,
    };
  return { ...land, roads: [], cities: [], towns: [], edition: NO_ROADS };
}

/** Is an edition's disc installed at the catalog's current version? (A
 *  stale one would open the Setup wizard on mount.) False when the catalog
 *  cannot be read. */
export async function editionCurrent(id: string): Promise<boolean> {
  try {
    return (await packages()).some((p) => p.id === id && p.state === "current");
  } catch {
    return false;
  }
}

/** "base" and every disc installed at the catalog's current version (an
 *  empty catalog read leaves only "base"). */
export async function currentEditions(): Promise<Set<string>> {
  const out = new Set(["base"]);
  try {
    for (const p of await packages()) if (p.state === "current") out.add(p.id);
  } catch {
    /* the catalog could not be read: only the built-in map */
  }
  return out;
}

/**
 * Load an edition for a trip, WITHOUT installing and WITHOUT remembering it
 * as the user's choice: call it only for "base" or a disc `editionCurrent`
 * says is current (ensureDisc then mounts it at once).
 */
export async function loadInstalledEdition(id: string, reuse?: ReuseOverlay, region?: AtlasRegion) {
  if (id === "base") return attachOverlays(await loadBase(), reuse);
  if (id === NO_ROADS) return attachOverlays(await loadRoadless(region), reuse);
  const base = await ensureDisc(id);
  return attachOverlays(await loadFromDisc(base, id), reuse);
}

/**
 * Switch to an edition from the Layers panel: "base" loads the vendored map,
 * NO_ROADS the road-less map; any other
 * id installs the disc on demand (Setup wizard) if needed, mounts it and loads it.
 * Remembers nothing (the caller saves the map choice). Rejects with CancelError
 * if the user cancels.
 */
export async function loadEdition(id: string, reuse?: ReuseOverlay, region?: AtlasRegion) {
  if (id === "base") return attachOverlays(await loadBase(), reuse);
  if (id === NO_ROADS) return attachOverlays(await loadRoadless(region), reuse);
  const base = await ensureDisc(id);
  return attachOverlays(await loadFromDisc(base, id), reuse);
}
