// Atlas data source — resolves the map dataset the renderer draws, from one of
// two backings:
//
//   • the optional "Atlas Data" disc (issue #288), when installed — a sharded,
//     higher-resolution US map mounted read-only at /Discs/Atlas Data. Each
//     layer is a gzipped JSON shard (built by scripts/build-atlas-data-iso.mjs);
//     we read meta.json to learn which layers exist, then load them off the
//     mounted volume via the VFS.
//   • the tiny vendored base map (./us.json), otherwise — instant, offline, no
//     disc required.
//
// Both return the SAME shape the renderer consumes, so the app is agnostic to
// which is active (it only reads `.detailed` for UI):
//   { bbox, states:[{rings}], lakes:[{rings}], roads:[{pts}],
//     cities:[{lon,lat,name,state?,pop?,cap?}],
//     counties?:[{name?,state?,rings}], secondaryRoads?:[{pts,cls?}],
//     detailed: boolean, source: "disc" | "base" }
//
// The disc install is OPTIONAL and user-driven — ensureDetail() runs the Setup
// wizard on demand (toolbar action); launching Atlas never forces it.

import { ensureDisc, CancelError } from "../../packages/install.js";
import { readMaybeGzText } from "../../packages/gz.js";
import { readBlob, stat as vfsStat } from "../../vfs/index.js";

export { CancelError };

const PKG_ID = "atlas-data";
const ISO_PATH = "/Home/Library/Discs/atlas-data.iso";

// meta.layers key → shard path on the disc.
const SHARD_PATHS = {
  states: "/geometry/states.json",
  counties: "/geometry/counties.json",
  lakes: "/water/lakes.json",
  roads: "/roads/primary.json",
  secondaryRoads: "/roads/secondary.json",
  cities: "/places/cities.json",
};

/** Is the Atlas Data disc already installed? (lets the UI offer install vs. mark installed) */
export async function detailInstalled() {
  return !!(await vfsStat(ISO_PATH));
}

// Read + inflate a gzipped JSON shard off the mounted disc. `path` is rooted
// ("/meta.json", "/geometry/states.json"), so it joins to `base` directly.
async function readShard(base, path) {
  const blob = await readBlob(`${base}${path}`);
  return JSON.parse(await readMaybeGzText(blob));
}

// Load the detailed dataset off the mounted disc. `base` is the mount path
// (e.g. "/Discs/Atlas Data"). Only the layers meta declares are fetched.
async function loadFromDisc(base) {
  const meta = await readShard(base, "/meta.json");
  const layers = meta.layers || {};
  const ds = { bbox: meta.bbox, detailed: true, source: "disc" };

  ds.states = layers.states ? await readShard(base, SHARD_PATHS.states) : [];
  ds.lakes = layers.lakes ? await readShard(base, SHARD_PATHS.lakes) : [];
  ds.roads = layers.roads ? await readShard(base, SHARD_PATHS.roads) : [];
  ds.cities = layers.cities ? await readShard(base, SHARD_PATHS.cities) : [];
  if (layers.counties) ds.counties = await readShard(base, SHARD_PATHS.counties);
  if (layers.secondaryRoads) ds.secondaryRoads = await readShard(base, SHARD_PATHS.secondaryRoads);
  return ds;
}

// The vendored base map. Immutable once loaded, so caching the fetch is safe.
let basePromise = null;
async function loadBase() {
  if (!basePromise) {
    basePromise = fetch(new URL("./us.json", import.meta.url))
      .then((r) => r.json())
      .catch((err) => {
        basePromise = null; // allow retry on next launch
        throw err;
      });
  }
  const b = await basePromise;
  return { ...b, detailed: false, source: "base" };
}

/**
 * Resolve the active dataset: the detailed disc if it's already installed
 * (mounts instantly + offline from the stored .iso), else the base map. Never
 * triggers the Setup wizard — that's ensureDetail()'s job.
 */
export async function loadAtlasData() {
  if (await detailInstalled()) {
    try {
      const base = await ensureDisc(PKG_ID); // already installed → instant mount
      return await loadFromDisc(base);
    } catch {
      // A corrupt/unreadable disc shouldn't strand the app — fall back to base.
      return loadBase();
    }
  }
  return loadBase();
}

/**
 * Install + mount the Atlas Data disc on demand (runs the Setup wizard), then
 * return the detailed dataset. Rejects with CancelError if the user cancels.
 */
export async function ensureDetail() {
  const base = await ensureDisc(PKG_ID);
  return loadFromDisc(base);
}
