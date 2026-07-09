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
  // The detailed map + the vintage annual editions ship as OPTIONAL on-demand
  // disc packages (issue #288 mechanism): Atlas runs fine on the tiny vendored
  // base map (us.json), and the user opts into "Atlas Data" (Natural Earth) or a
  // throwback TIGER/Line year (1992 / 2000 / 2006) from the toolbar edition menu.
  // Installed on demand — never forced on launch — and listed in Add/Remove
  // Programs.
  packages: [
    { id: "atlas-data", optional: true },
    { id: "atlas-terrain", optional: true },
    { id: "atlas-hydro", optional: true },
    { id: "atlas-1992", optional: true },
    { id: "atlas-2000", optional: true },
    { id: "atlas-2006", optional: true },
  ],
  module: () => import("./index.ts"),
};
