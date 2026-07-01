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
// Edition installs are OPTIONAL and user-driven (the toolbar edition menu →
// loadEdition runs the Setup wizard on demand); launching Atlas never forces one.

import { ensureDisc, CancelError } from "../../packages/install.js";
import { readMaybeGzText } from "../../packages/gz.js";
import { readBlob, stat as vfsStat } from "../../vfs/index.js";
import { openTiledSource } from "./tiled-source.js";

export { CancelError };

// The selectable editions, in menu order. `id` is the package id; the disc
// mounts at /Discs/<volumeName> but loadFromDisc only needs the mount path
// ensureDisc returns, so the volume name isn't duplicated here.
export const EDITIONS = [
  { id: "atlas-data", label: "Detailed", sub: "Natural Earth" },
  { id: "atlas-2006", label: "2006 Edition", sub: "TIGER/Line" },
  { id: "atlas-2000", label: "2000 Edition", sub: "TIGER/Line" },
  { id: "atlas-1992", label: "1992 Edition", sub: "TIGER/Line" },
];

// Which edition is active, remembered across launches (restored only if the disc
// is still installed). "base" = the vendored map.
const ACTIVE_KEY = "cb.atlas.edition";
export function getActiveEditionId() {
  try {
    return localStorage.getItem(ACTIVE_KEY) || "base";
  } catch {
    return "base";
  }
}
function setActiveEditionId(id) {
  try {
    localStorage.setItem(ACTIVE_KEY, id);
  } catch {
    /* private mode / no storage — non-fatal */
  }
}

const isoPathOf = (id) => `/Home/Library/Discs/${id}.iso`;

/** Is a given edition's disc already installed? */
export async function editionInstalled(id) {
  return !!(await vfsStat(isoPathOf(id)));
}

/** The set of installed edition ids (drives the menu's checkmarks). */
export async function installedEditionIds() {
  const out = new Set();
  for (const e of EDITIONS) if (await editionInstalled(e.id)) out.add(e.id);
  return out;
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
async function readShard(base, path) {
  const blob = await readBlob(`${base}${path}`);
  return JSON.parse(await readMaybeGzText(blob));
}

// Load the dataset off a mounted disc. `base` is the mount path; only the layers
// meta declares are fetched.
async function loadFromDisc(base, editionId) {
  const meta = await readShard(base, "/meta.json");
  // Vintage editions ship a PMTiles vector-tile archive instead of whole-array
  // JSON shards (the national street networks are far too dense to load whole).
  if (meta.format === "pmtiles") return loadTiledDisc(base, meta, editionId);
  const layers = meta.layers || {};
  const ds = { bbox: meta.bbox, detailed: true, source: "disc", edition: editionId };
  ds.states = layers.states ? await readShard(base, SHARD_PATHS.states) : [];
  ds.lakes = layers.lakes ? await readShard(base, SHARD_PATHS.lakes) : [];
  ds.roads = layers.roads ? await readShard(base, SHARD_PATHS.roads) : [];
  ds.cities = layers.cities ? await readShard(base, SHARD_PATHS.cities) : [];
  if (layers.counties) ds.counties = await readShard(base, SHARD_PATHS.counties);
  if (layers.secondaryRoads) ds.secondaryRoads = await readShard(base, SHARD_PATHS.secondaryRoads);
  return ds;
}

// Load a PMTiles vintage edition: the roads/places live in the tile archive
// (range-read per viewport), and the state/lake land context is borrowed from
// the vendored base map so the streets draw on a real coastline. The renderer
// reads `.tiled` (a TiledSource) for roads/cities and falls back to .states/
// .lakes for the static land. `onTileLoad` is wired by the app after load.
async function loadTiledDisc(base, meta, editionId) {
  const blob = await readBlob(`${base}${meta.tiles || "/roads.pmtiles"}`);
  const tiled = await openTiledSource(blob);
  const land = await loadBase();
  return {
    // Fit the initial view to the base map's CONUS bbox — the tile archive's own
    // bbox spans the antimeridian (Alaska) and would zoom out to the whole globe.
    bbox: land.bbox,
    states: land.states,
    lakes: land.lakes,
    roads: [],
    cities: [],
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
let basePromise = null;
let worldPromise = null;
export async function loadBase() {
  if (!basePromise) {
    basePromise = fetch(new URL("./us.json", import.meta.url))
      .then((r) => r.json())
      .catch((err) => {
        basePromise = null; // allow retry on next launch
        throw err;
      });
  }
  if (!worldPromise) {
    // The global backdrop is nice-to-have — if it fails to load the US base map
    // still renders, so swallow the error rather than failing the whole app.
    worldPromise = fetch(new URL("./world.json", import.meta.url))
      .then((r) => r.json())
      .catch(() => null);
  }
  const [b, world] = await Promise.all([basePromise, worldPromise]);
  return { ...b, world, detailed: false, source: "base", edition: "base" };
}

// ---- detailed water overlays (optional streaming disc addons) --------------
// ORTHOGONAL layers (not editions) streamed from a disc and attached to whatever
// edition is active, drawn in place of the simple world.json backdrop where
// their tiles have loaded. Two independent, composable overlays:
//   • terrain (atlas-terrain) → ds.waterTiled — worldwide NE-10m land/water/rivers
//   • hydro   (atlas-hydro)   → ds.hydroTiled — US NHD waterbodies + every creek
// A disc's meta.tiles names its PMTiles; the decoder handles whichever layers
// (land/water/rivers) each archive carries.
function makeOverlay(id, storageKey, slot) {
  const enabled = () => {
    try {
      return localStorage.getItem(storageKey) === "1";
    } catch {
      return false;
    }
  };
  const setEnabled = (on) => {
    try {
      localStorage.setItem(storageKey, on ? "1" : "0");
    } catch {
      /* private mode / no storage — non-fatal */
    }
  };
  const installed = () => editionInstalled(id);
  // Open the installed disc as a streaming TiledSource (instant when already
  // installed; ensureDisc runs the Setup wizard otherwise).
  const open = async () => {
    const base = await ensureDisc(id);
    const meta = await readShard(base, "/meta.json");
    const blob = await readBlob(`${base}${meta.tiles || "/terrain.pmtiles"}`);
    return openTiledSource(blob);
  };
  return { id, slot, enabled, setEnabled, installed, open };
}

const OVERLAYS = [
  makeOverlay("atlas-terrain", "cb.atlas.terrain", "waterTiled"),
  makeOverlay("atlas-hydro", "cb.atlas.hydro", "hydroTiled"),
];
const overlayOf = (id) => OVERLAYS.find((o) => o.id === id);

export const TERRAIN_ID = "atlas-terrain";
export const HYDRO_ID = "atlas-hydro";
export const terrainEnabled = () => overlayOf(TERRAIN_ID).enabled();
export const hydroEnabled = () => overlayOf(HYDRO_ID).enabled();
export const terrainInstalled = () => overlayOf(TERRAIN_ID).installed();
export const hydroInstalled = () => overlayOf(HYDRO_ID).installed();

// Attach every enabled+installed overlay to a dataset — silent no-op for ones
// that aren't (never triggers an install/wizard).
async function attachOverlays(ds) {
  for (const o of OVERLAYS) {
    if (!o.enabled()) continue;
    if (!(await o.installed())) continue;
    try {
      ds[o.slot] = await o.open();
    } catch (err) {
      console.warn(`atlas: ${o.id} overlay failed to load`, err);
    }
  }
  return ds;
}

// User-driven install+enable (Setup wizard if needed) → { slot, src } for the
// caller to attach to the live dataset. Rejects with CancelError on cancel.
async function installOverlay(id) {
  const o = overlayOf(id);
  const src = await o.open();
  o.setEnabled(true);
  return { slot: o.slot, src };
}
export const installTerrain = () => installOverlay(TERRAIN_ID);
export const installHydro = () => installOverlay(HYDRO_ID);
export const disableTerrain = () => overlayOf(TERRAIN_ID).setEnabled(false);
export const disableHydro = () => overlayOf(HYDRO_ID).setEnabled(false);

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
 * Switch to an edition from the menu: "base" loads the vendored map; any other
 * id installs the disc on demand (Setup wizard) if needed, mounts it, loads it,
 * and remembers the choice. Rejects with CancelError if the user cancels.
 */
export async function loadEdition(id) {
  if (id === "base") {
    setActiveEditionId("base");
    return attachOverlays(await loadBase());
  }
  const base = await ensureDisc(id);
  const ds = await loadFromDisc(base, id);
  setActiveEditionId(id); // only persisted once the install/mount succeeded
  return attachOverlays(ds);
}
