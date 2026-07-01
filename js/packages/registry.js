// In-repo catalog of installable disc packages (issue #288). Each entry
// is the static truth about one package; ensureDisc(pkgId) consumes it.
// Republishing a rebuilt .iso means bumping `version` + `sha256` here and
// uploading the new object to R2 (see scripts/build-sample-iso-package.mjs).
// The `linux` guest image IS listed here, as a channel row (pc#315 originally
// kept it out; it's now unified so Add/Remove Programs + ownerOfPackage treat it
// like any other channel package, and the Linux app declares it in its manifest
// `packages`). Its boot-only extras (minEngine ABI guard, nixCacheBaseUrl, the
// 3-member boot bundle) are still read from the same packages/linux/latest.json
// by js/packages/linux-channel.js — the registry row drives discovery/install,
// linux-channel.js drives the boot.
//
// `url` points at the CORP-stamped preview Worker's packages/ route:
//   https://pc-previews.eric-c6b.workers.dev/packages/<id>/<version>.iso
// The sha256 is verified over the downloaded bytes before anything is
// persisted or mounted.

/**
 * @typedef {Object} PackageEntry
 * @property {string} pkgId      Stable id apps reference.
 * @property {string} title      Human label shown in the Setup wizard.
 * @property {string} isoName    Filename under /Home/Library/Discs/.
 * @property {string} url        CORP-stamped absolute URL to the .iso.
 * @property {number} bytes      Expected size (drives the progress bar).
 * @property {string} sha256     Lowercase hex digest of the .iso bytes.
 * @property {number|string} version  Bumped on every rebuild; staleness check.
 *   A number for the in-repo disc channels; a content-hash string for `linux`.
 * @property {string} volumeName Mounted disc name under /Discs/.
 * @property {string} [icon]     px- glyph for the Add/Remove row (default px-cd).
 * @property {boolean} [channel] When true, the live version + digest are
 *   resolved at runtime from `packages/<id>/latest.json` on R2 (see
 *   js/packages/channel.js); the version/bytes/sha256/url here are only the
 *   seed/offline fallback. Republishing such a disc is pure R2 writes — no
 *   commit-back to this file, no redeploy (issue #297).
 */

/** @type {Record<string, PackageEntry>} */
const PACKAGES = {
  // The Linux guest image — a CROSS-REPO channel published from nix-wasm
  // (`nix build .#linux-image`), not a pc-committed disc. The live version (an
  // image content hash) + digest come from packages/linux/latest.json on R2; the
  // seed below is a placeholder (the channel pointer always exists, so the seed
  // url is never fetched). js/packages/linux-channel.js reads the SAME latest.json
  // for the boot-only minEngine ABI guard + nixCacheBaseUrl; this row drives
  // discovery + install in Add/Remove Programs (the Linux app declares it in its
  // manifest `packages`). See .claude/rules/disc-packages.md §"linux".
  linux: {
    pkgId: "linux",
    title: "Linux System",
    isoName: "linux.iso",
    volumeName: "Linux System",
    icon: "px-linux",
    channel: true,
    url: "https://pc-previews.eric-c6b.workers.dev/packages/linux/seed.iso",
    bytes: 0,
    sha256: "",
    version: "0",
  },
  sample: {
    pkgId: "sample",
    title: "Sample Disc",
    isoName: "sample.iso",
    url: "https://pc-previews.eric-c6b.workers.dev/packages/sample/1.iso",
    bytes: 59392,
    sha256: "a9260b59b8094b49753ddad804611b3f73d54a28cf547a5081acd1a5f392a4ad",
    version: 1,
    volumeName: "Sample Disc",
  },
  omnia: {
    pkgId: "omnia",
    title: "Omnia Reference",
    isoName: "omnia.iso",
    // CHANNEL package (issue #297): the live version + digest come from
    // packages/omnia/latest.json on R2; the fields below are only the seed /
    // offline fallback. The "Rebuild Omnia disc" workflow publishes latest.json
    // instead of committing digests back here. The seed below MUST match the
    // object currently at the seed url (1.iso) — keep it in sync if 1.iso is
    // ever republished. Current 1.iso = the gzipped v1 disc (#297).
    channel: true,
    url: "https://pc-previews.eric-c6b.workers.dev/packages/omnia/1.iso",
    bytes: 103612416,
    sha256: "ba59672e9cc4181dcb867ddb1f4b53a01217af9acf9a5c5d0ac879e2e7336b01",
    version: 1,
    volumeName: "Omnia Reference",
  },
  // Optional detail disc for the Atlas app: a sharded, higher-resolution US
  // map (states/territories, counties, primary + secondary roads, more places)
  // that upgrades the tiny vendored base map (js/apps/atlas/us.json). Built by
  // scripts/build-atlas-data-iso.mjs; the seed below is the --from-base
  // bootstrap fixture (test-fixtures/atlas-data.iso). Channel package — the
  // live version + digest come from packages/atlas-data/latest.json on R2; keep
  // the seed in sync with whatever object currently sits at the seed url (1.iso).
  "atlas-data": {
    pkgId: "atlas-data",
    title: "Atlas Data",
    isoName: "atlas-data.iso",
    channel: true,
    url: "https://pc-previews.eric-c6b.workers.dev/packages/atlas-data/1.iso",
    bytes: 1507328,
    sha256: "63613765e4403363f3751bc3d09d7e841fde8ea966670ccb7aa1579f40df06cb",
    version: 1,
    volumeName: "Atlas Data",
  },
  // Vintage TIGER/Line annual editions for the Atlas app — the throwback "Atlas
  // USA '92/'00/'06" shelf (built by scripts/atlas/build-tiger-edition.mjs from
  // legacy Census TIGER/Line via GDAL, published nationally by the
  // atlas-vintage-disc workflow). Channel packages: the live version + digest
  // come from packages/<id>/latest.json on R2 once the workflow runs. Until the
  // first publish there is no seed object, so bytes/sha256 are zeroed (the
  // channel resolver treats this as "not yet published" — same as omnia-images).
  "atlas-1992": {
    pkgId: "atlas-1992",
    title: "Atlas USA 1992",
    isoName: "atlas-1992.iso",
    channel: true,
    url: "https://pc-previews.eric-c6b.workers.dev/packages/atlas-1992/1.iso",
    bytes: 0,
    sha256: "0000000000000000000000000000000000000000000000000000000000000000",
    version: 1,
    volumeName: "Atlas Data 1992",
  },
  "atlas-2000": {
    pkgId: "atlas-2000",
    title: "Atlas USA 2000",
    isoName: "atlas-2000.iso",
    channel: true,
    url: "https://pc-previews.eric-c6b.workers.dev/packages/atlas-2000/1.iso",
    bytes: 0,
    sha256: "0000000000000000000000000000000000000000000000000000000000000000",
    version: 1,
    volumeName: "Atlas Data 2000",
  },
  "atlas-2006": {
    pkgId: "atlas-2006",
    title: "Atlas USA 2006",
    isoName: "atlas-2006.iso",
    channel: true,
    url: "https://pc-previews.eric-c6b.workers.dev/packages/atlas-2006/1.iso",
    bytes: 0,
    sha256: "0000000000000000000000000000000000000000000000000000000000000000",
    version: 1,
    volumeName: "Atlas Data 2006",
  },
  // Detailed terrain overlay for the Atlas app — worldwide Natural Earth 1:10m
  // land / water / rivers as a streaming PMTiles archive (built by
  // scripts/atlas/build-terrain-disc.mjs, published by the atlas-terrain-disc
  // workflow). Unlike the mutually-exclusive road editions this is an ORTHOGONAL
  // overlay: once installed it sharpens the coastline/lakes/rivers of whatever
  // edition is active (base or vintage). Channel package — bytes/sha256 zeroed
  // until the first publish (same "not yet published" state as the vintage discs).
  "atlas-terrain": {
    pkgId: "atlas-terrain",
    title: "Atlas Detailed Terrain",
    isoName: "atlas-terrain.iso",
    channel: true,
    url: "https://pc-previews.eric-c6b.workers.dev/packages/atlas-terrain/1.iso",
    bytes: 0,
    sha256: "0000000000000000000000000000000000000000000000000000000000000000",
    version: 1,
    volumeName: "Atlas Terrain",
  },
  // US Hydrography overlay for the Atlas app — ultra-detailed "zoom to the creek"
  // water from USGS NHD (every stream + waterbody), a streaming PMTiles archive
  // (built per-state by scripts/atlas/build-nhd-edition.mjs, published by the
  // atlas-hydro-disc workflow). A SECOND orthogonal overlay that composes on top
  // of atlas-terrain (terrain draws the coastline/land; NHD the fine water).
  // Channel package — bytes/sha256 zeroed until the first publish.
  "atlas-hydro": {
    pkgId: "atlas-hydro",
    title: "Atlas US Hydrography",
    isoName: "atlas-hydro.iso",
    channel: true,
    url: "https://pc-previews.eric-c6b.workers.dev/packages/atlas-hydro/1.iso",
    bytes: 0,
    sha256: "0000000000000000000000000000000000000000000000000000000000000000",
    version: 1,
    volumeName: "Atlas Hydro",
  },
  // Optional companion to "omnia": the EB1911 plate scans (#291). Image-heavy,
  // so it's a separate disc the user opts into (the Omnia manifest lists it as
  // an optional component); the base reference disc stays lean without it.
  // Also a channel package — latest.json published by the workflow.
  "omnia-images": {
    pkgId: "omnia-images",
    title: "Omnia Images",
    isoName: "omnia-images.iso",
    channel: true,
    url: "https://pc-previews.eric-c6b.workers.dev/packages/omnia-images/1.iso",
    bytes: 0,
    sha256: "0000000000000000000000000000000000000000000000000000000000000000",
    version: 1,
    volumeName: "Omnia Images",
  },
};

/** @param {string} pkgId */
export function getPackage(pkgId) {
  const entry = PACKAGES[pkgId];
  if (!entry) throw new Error(`Unknown package: ${pkgId}`);
  return entry;
}

export function listPackages() {
  return Object.values(PACKAGES);
}
