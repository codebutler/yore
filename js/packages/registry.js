// In-repo catalog of installable disc packages (issue #288). Each entry
// is the static truth about one package; ensureDisc(pkgId) consumes it.
// Republishing a rebuilt .iso means bumping `version` + `sha256` here and
// uploading the new object to R2 (see scripts/build-sample-iso-package.mjs).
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
 * @property {number} version    Bumped on every rebuild; staleness check.
 * @property {string} volumeName Mounted disc name under /Discs/.
 */

/** @type {Record<string, PackageEntry>} */
const PACKAGES = {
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
    url: "https://pc-previews.eric-c6b.workers.dev/packages/omnia/1.iso",
    // bytes + sha256 are set by the build (scripts/build-omnia-iso-package.mjs)
    // and kept in sync by the manual "Rebuild Omnia disc" workflow, which
    // uploads the .iso to R2 and writes these values back here.
    bytes: 273141760,
    sha256: "2bd5085f7fbffba41eb67a71f2b091c1313381762d12fa54ff10658f0528d4a3",
    version: 1,
    volumeName: "Omnia Reference",
  },
  // Optional companion to "omnia": the EB1911 plate scans (#291). Image-heavy,
  // so it's a separate disc the user opts into (the Omnia manifest lists it as
  // an optional component); the base reference disc stays lean without it.
  // bytes + sha256 are placeholders until the "Rebuild Omnia disc" workflow
  // (with images) builds + uploads the .iso and writes the real digest back.
  "omnia-images": {
    pkgId: "omnia-images",
    title: "Omnia Images",
    isoName: "omnia-images.iso",
    url: "https://pc-previews.eric-c6b.workers.dev/packages/omnia-images/1.iso",
    bytes: 0,
    sha256: "0000000000000000000000000000000000000000000000000000000000000000",
    version: 1,
    volumeName: "Omnia Images",
  },
  // The Linux app's base /nix system image (squashfs). Unlike the other entries
  // this is NOT mounted as a /Discs disc — the Linux app pulls it via
  // ensurePackageBytes() and feeds the raw bytes to the guest kernel's virtio-blk
  // device (it mounts the squashfs itself). Hosted on R2; built by nix-wasm's
  // `.#wasm-base-squashfs`. Bump version + sha256 when republishing a new image.
  "linux-base": {
    pkgId: "linux-base",
    title: "Linux Base System",
    isoName: "linux-base.squashfs",
    url: "https://pc-previews.eric-c6b.workers.dev/packages/linux-base/1",
    bytes: 53485568,
    sha256: "49f7ec58c66ddb0e4c9e6b29782e87b47ed391352c5d29d194a61650211a1935",
    version: 1,
    volumeName: "Linux Base System",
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
