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
    sha256: "1d8e752de13c2804d560ebce367e730d62820bf457a788b0e65a46e58ffa6dff",
    version: 1,
    volumeName: "Omnia Reference",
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
