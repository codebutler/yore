// Atlas data source — resolves the map dataset the renderer draws, from one of:
//
//   • the vendored base map (./us.json) — instant, offline, always available.
//   • an optional "edition" disc (issue #288), when installed — a sharded,
//     higher-resolution US map mounted read-only at /Discs/Atlas Data <name>.
//     Editions are the throwback shelf: the Natural Earth "Detailed" disc plus
//     the vintage TIGER/Line annual editions (1992 / 2000 / 2006). Each layer is
//     a gzipped JSON shard (built by scripts/build-atlas-data-iso.mjs and
//     scripts/atlas/build-tiger-edition.mjs); meta.json lists which layers exist.
//
// Every backing returns the SAME shape the renderer consumes, so the app is
// agnostic to which is active (it reads `.detailed` / `.edition` only for UI):
//   { bbox, states:[{rings}], lakes:[{rings}], roads:[{pts,cls?}],
//     cities:[{lon,lat,name,state?,pop?,cap?}],
//     counties?:[{...}], secondaryRoads?:[{pts,cls?}],
//     detailed: boolean, source: "disc" | "base", edition: string }
//
// Edition installs are OPTIONAL and user-driven (the Layers panel →
// loadEdition runs the Setup wizard on demand); launching Atlas never forces one.

import { ensureDisc } from "../../sdk/system/packages.ts";
import { CancelError } from "../../sdk/system/packages/cancel.ts";
import { readMaybeGzText } from "../../sdk/system/packages/internal/gz.ts";
import { readBlob, stat as vfsStat } from "../../sdk/system/files.ts";
import { openTiledSource, TiledSource } from "./tiled-source.ts";
import { readSetting, writeSetting } from "../../sdk/platform/storage.ts";
import type { JsonValue } from "../../sdk/std/json-value.ts";
import { hasDirectionsData } from "./layers.ts";
import type { EditionData } from "./route-client.ts";

export { CancelError };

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
export const LAYER_SOURCES = [
  { id: "base", group: "roads", label: "Built-in highways", sub: "Natural Earth", builtin: true },
  { id: "atlas-data", group: "roads", label: "Detailed", sub: "Natural Earth" },
  { id: "atlas-2006", group: "roads", label: "2006 Edition", sub: "TIGER/Line" },
  { id: "atlas-2000", group: "roads", label: "2000 Edition", sub: "TIGER/Line" },
  { id: "atlas-1992", group: "roads", label: "1992 Edition", sub: "TIGER/Line" },
  {
    id: "atlas-terrain",
    overlay: true,
    label: "Detailed terrain",
    sub: "Natural Earth",
    region: "Worldwide",
    provides: ["land", "water", "rivers"],
  },
  {
    id: "atlas-hydro",
    overlay: true,
    label: "US hydrography",
    sub: "USGS NHD",
    region: "United States",
    provides: ["water", "rivers"],
  },
];
export const ROAD_SOURCES = LAYER_SOURCES.filter((s) => s.group === "roads");
export const OVERLAY_SOURCES = LAYER_SOURCES.filter((s) => s.overlay);

// Which edition is active, remembered across launches (restored only if the disc
// is still installed). "base" = the vendored map.
const ACTIVE_KEY = "yore.atlas.edition";
export function getActiveEditionId() {
  return readSetting(ACTIVE_KEY) || "base";
}
function setActiveEditionId(id: string) {
  writeSetting(ACTIVE_KEY, id);
}

const isoPathOf = (id: string) => `/Home/Library/Discs/${id}.iso`;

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

/**
 * An installed edition's routing roads, the gzipped shard as a Blob (the
 * route worker inflates and parses it), or null when its disc has none (a
 * disc built before directions: meta.json has no `routing`). Same rule as
 * discMeta: only for a disc that is installed and current.
 */
export async function editionRoutingRoads(id: string): Promise<Blob | null> {
  const base = await ensureDisc(id);
  const meta = (await readShard(base, "/meta.json")) as JsonValue;
  if (!hasDirectionsData(meta)) return null;
  return readBlob(`${base}${ROUTING_SHARD}`);
}

/**
 * A TIGER edition's routing, place and address files, each a Blob off the
 * mounted disc (read lazily: the route worker slices them). `address` is
 * keyed by state FIPS code ("09").
 */
export interface TigerFiles {
  year: number;
  graph: Blob;
  graphGeom: Blob;
  local: Blob;
  places: Blob;
  highways: Blob;
  address: Record<string, Blob>;
}

/** meta.json's `tiger` member (scripts/atlas/tiger/disc.ts discMeta). */
interface TigerMeta {
  year: number;
  graph: string;
  graphGeom: string;
  local: string;
  places: string;
  highways: string;
  /** "/address/{ss}.bin": `{ss}` is a state FIPS code. */
  address: string;
  states: string[];
}

function tigerMeta(meta: JsonValue): TigerMeta | null {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
  const t = (meta as { readonly [key: string]: JsonValue })["tiger"];
  if (!t || typeof t !== "object" || Array.isArray(t)) return null;
  const m = t as { readonly [key: string]: JsonValue };
  const str = (k: string): string => {
    const v = m[k];
    if (typeof v !== "string") throw new Error(`atlas: meta.tiger.${k} is not a path`);
    return v;
  };
  const year = m["year"];
  const states = m["states"];
  if (typeof year !== "number" || !Array.isArray(states))
    throw new Error("atlas: meta.tiger has no year or states");
  return {
    year,
    graph: str("graph"),
    graphGeom: str("graphGeom"),
    local: str("local"),
    places: str("places"),
    highways: str("highways"),
    address: str("address"),
    states: states.filter((s): s is string => typeof s === "string"),
  };
}

/** A TIGER disc's files off its mount, as meta.json's `tiger` member names them. */
async function tigerFilesAt(base: string, t: TigerMeta): Promise<TigerFiles> {
  const at = (path: string) => readBlob(`${base}${path}`);
  const address: Record<string, Blob> = {};
  for (const st of t.states) address[st] = await at(t.address.replace("{ss}", st));
  return {
    year: t.year,
    graph: await at(t.graph),
    graphGeom: await at(t.graphGeom),
    local: await at(t.local),
    places: await at(t.places),
    highways: await at(t.highways),
    address,
  };
}

/**
 * An installed TIGER edition's files for the route worker, or null when its
 * disc carries no routing data (built before directions: meta.json has no
 * `routing`, or no `tiger` member), which then routes on the built-in
 * highways. Same rule as discMeta: only for a disc that is installed and
 * current.
 */
export async function editionTigerFiles(id: string): Promise<TigerFiles | null> {
  const base = await ensureDisc(id);
  const meta = (await readShard(base, "/meta.json")) as JsonValue;
  if (!hasDirectionsData(meta)) return null;
  const t = tigerMeta(meta);
  return t ? tigerFilesAt(base, t) : null;
}

/**
 * What the route worker routes an edition on (route-client.ts EditionData),
 * decided by the disc's own meta.json: a `tiger` member makes it a TIGER
 * disc's files, else Detailed's routing roads; null when the disc has no
 * routing data.
 */
export async function editionData(id: string): Promise<EditionData> {
  const base = await ensureDisc(id);
  const meta = (await readShard(base, "/meta.json")) as JsonValue;
  if (!hasDirectionsData(meta)) return null;
  const t = tigerMeta(meta);
  if (t) return { kind: "tiger", files: await tigerFilesAt(base, t) };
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
async function readShard(base: string, path: string) {
  const blob = await readBlob(`${base}${path}`);
  return JSON.parse(await readMaybeGzText(blob));
}

// Structural shapes of the parsed shard JSON — see the file header comment
// for the field list the renderer consumes. `readShard`/JSON.parse can't
// prove these at compile time (untrusted disc content), so this is a
// documented contract, not a runtime-verified one — same trust boundary the
// old `any` left implicit.
interface RingGeom {
  rings: [number, number][][];
}
interface LineGeom {
  pts: [number, number][];
}
interface RoadGeom extends LineGeom {
  cls?: string;
  /** Built-in map: route number or name, "I"/"US"/"S"/"O"/"F" level, NE type. */
  name?: string;
  lvl?: string;
  type?: string;
}
/** A built-in map town (us.json `towns`): the denser place list. */
interface TownGeom {
  lon: number;
  lat: number;
  name: string;
  state: string;
  pop?: number;
}
interface CityGeom {
  lon: number;
  lat: number;
  name: string;
  state?: string;
  pop?: number;
  cap?: boolean;
}
interface WorldLayer {
  land: RingGeom[];
  countries: RingGeom[];
  lakes: RingGeom[];
  rivers: LineGeom[];
}
interface OverlayRecord {
  id: string;
  provides: string[];
  src: TiledSource;
}

// The shape every backing (disc/base/tiled) resolves to — see the file header
// comment for the field list the renderer consumes.
type AtlasDataset = {
  bbox: [number, number, number, number];
  detailed: boolean;
  source: string;
  edition: string;
  states?: RingGeom[];
  lakes?: RingGeom[];
  roads?: RoadGeom[];
  cities?: CityGeom[];
  towns?: TownGeom[];
  counties?: RingGeom[];
  secondaryRoads?: RoadGeom[];
  world?: WorldLayer;
  tiled?: TiledSource;
  overlays?: OverlayRecord[];
};

// Load the dataset off a mounted disc. `base` is the mount path; only the layers
// meta declares are fetched.
async function loadFromDisc(base: string, editionId: string): Promise<AtlasDataset> {
  const meta = await readShard(base, "/meta.json");
  // Vintage editions ship a PMTiles vector-tile archive instead of whole-array
  // JSON shards (the national street networks are far too dense to load whole).
  if (meta.format === "pmtiles") return loadTiledDisc(base, meta, editionId);
  const layers = meta.layers || {};
  const ds: AtlasDataset = { bbox: meta.bbox, detailed: true, source: "disc", edition: editionId };
  ds.states = layers.states ? await readShard(base, SHARD_PATHS.states) : [];
  ds.lakes = layers.lakes ? await readShard(base, SHARD_PATHS.lakes) : [];
  ds.roads = layers.roads ? await readShard(base, SHARD_PATHS.roads) : [];
  ds.cities = layers.cities ? await readShard(base, SHARD_PATHS.cities) : [];
  if (layers.counties) ds.counties = await readShard(base, SHARD_PATHS.counties);
  if (layers.secondaryRoads) ds.secondaryRoads = await readShard(base, SHARD_PATHS.secondaryRoads);
  // City labels "All" adds the built-in towns on every edition.
  ds.towns = (await loadBase()).towns;
  return ds;
}

// Load a PMTiles vintage edition: the roads/places live in the tile archive
// (range-read per viewport), and the state/lake land context is borrowed from
// the vendored base map so the streets draw on a real coastline. The renderer
// reads `.tiled` (a TiledSource) for roads/cities and falls back to .states/
// .lakes for the static land. `onTileLoad` is wired by the app after load.
async function loadTiledDisc(
  base: string,
  meta: { tiles?: string },
  editionId: string,
): Promise<AtlasDataset> {
  const blob = await readBlob(`${base}${meta.tiles || "/roads.pmtiles"}`);
  const tiled = await openTiledSource(blob);
  const land = await loadBase();
  return {
    // Fit the initial view to the base map's CONUS bbox — the tile archive's own
    // bbox spans the antimeridian (Alaska) and would zoom out to the whole globe.
    bbox: land.bbox,
    states: land.states,
    lakes: land.lakes,
    towns: land.towns,
    roads: [],
    cities: [],
    tiled,
    detailed: true,
    source: "disc",
    edition: editionId,
  };
}

// us.json's shape — the core dataset fields, pre-merge (bbox/detailed/source/
// edition get filled in by loadBase() below).
interface BaseMapJson {
  bbox: [number, number, number, number];
  states: RingGeom[];
  lakes: RingGeom[];
  roads: RoadGeom[];
  cities: CityGeom[];
  towns?: TownGeom[];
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
      .then((r) => r.json() as Promise<BaseMapJson>)
      .catch((err) => {
        basePromise = null; // allow retry on next launch
        throw err;
      });
  }
  if (!worldPromise) {
    // The global backdrop is nice-to-have — if it fails to load the US base map
    // still renders, so swallow the error rather than failing the whole app.
    worldPromise = fetch(new URL("./world.json", import.meta.url))
      .then((r) => r.json() as Promise<WorldLayer>)
      .catch(() => null);
  }
  const [b, world] = await Promise.all([basePromise, worldPromise]);
  return { ...b, world: world ?? undefined, detailed: false, source: "base", edition: "base" };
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
const overlayInstalled = (id: string) => editionInstalled(id);

// Open an overlay's disc as a streaming TiledSource (instant when already
// installed; ensureDisc runs the Setup wizard otherwise).
async function openOverlaySource(id: string) {
  const base = await ensureDisc(id);
  const meta = await readShard(base, "/meta.json");
  const blob = await readBlob(`${base}${meta.tiles || "/terrain.pmtiles"}`);
  return openTiledSource(blob);
}

// Attach every enabled+installed overlay to a dataset — silent no-op for ones
// that aren't (never triggers an install/wizard).
async function attachOverlays(ds: AtlasDataset): Promise<AtlasDataset> {
  ds.overlays = [];
  for (const o of OVERLAY_SOURCES) {
    if (!overlayEnabled(o.id)) continue;
    if (!(await overlayInstalled(o.id))) continue;
    try {
      ds.overlays.push({
        id: o.id,
        provides: o.provides ?? [],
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
  return { id, provides: o.provides, src };
}
export function disableOverlay(id: string) {
  setOverlayEnabled(id, false);
}

/**
 * Load the dataset for the active edition on launch, WITHOUT triggering any
 * install: the remembered edition if its disc is still installed (instant,
 * offline mount), else the base map. A corrupt/unreadable disc also falls back.
 * The terrain overlay is attached if the user previously enabled it.
 */
export async function loadActive() {
  const id = getActiveEditionId();
  let ds;
  if (id !== "base" && (await editionInstalled(id))) {
    try {
      const base = await ensureDisc(id); // already installed → instant mount
      ds = await loadFromDisc(base, id);
    } catch {
      ds = await loadBase();
    }
  } else {
    ds = await loadBase();
  }
  return attachOverlays(ds);
}

/**
 * Switch to an edition from the Layers panel: "base" loads the vendored map; any other
 * id installs the disc on demand (Setup wizard) if needed, mounts it, loads it,
 * and remembers the choice. Rejects with CancelError if the user cancels.
 */
export async function loadEdition(id: string) {
  if (id === "base") {
    setActiveEditionId("base");
    return attachOverlays(await loadBase());
  }
  const base = await ensureDisc(id);
  const ds = await loadFromDisc(base, id);
  setActiveEditionId(id); // only persisted once the install/mount succeeded
  return attachOverlays(ds);
}
