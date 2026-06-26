export const manifest = {
  label: "Atlas",
  kind: "app",
  category: "reference",
  icon: "px-globe",
  description:
    "Road atlas of the continental US — pan/zoom, pushpins, and a highway route planner with mileage.",
  keywords: [
    "map",
    "atlas",
    "atlas",
    "route",
    "directions",
    "trip",
    "highway",
    "city",
    "navigation",
    "pushpin",
  ],
  help: "js/apps/atlas/help.md",
  // The detailed map ships as an OPTIONAL on-demand disc package (issue #288
  // mechanism): Atlas runs fine on the tiny vendored base map (us.json), and
  // the user opts into "Atlas Data" for higher-resolution geometry, counties,
  // secondary roads, and more places. Installed on demand from the toolbar via
  // ensureDisc("atlas-data") — never forced on launch.
  packages: [{ id: "atlas-data", optional: true }],
  module: () => import("./index.js"),
};
