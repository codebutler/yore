import { EDITIONS } from "./catalog.ts";

export const manifest = {
  label: "Atlas",
  kind: "app",
  category: "reference",
  icon: "px-earth",
  fileIcon: "px-earth",
  // Trips (.trip): one window per trip (index.ts's document kind).
  opens: ["trip"],
  // Mail Directions… letters: Mail previews them with Atlas's card (mail-card.ts).
  mailKinds: ["atlas-directions"],
  description:
    "Road atlas of the continental US — pan/zoom, find, pushpins, and highway directions with mileage.",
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
    "trips",
  ],
  help: "apps/atlas/help.md",
  // The detailed map + the vintage annual editions ship as OPTIONAL on-demand
  // disc packages (issue #288 mechanism): Atlas runs fine on the tiny vendored
  // base map (us.json), and the user opts into "Atlas Data" (Natural Earth) or a
  // throwback TIGER/Line year (every catalog edition) from the Layers panel.
  // Installed on demand — never forced on launch — and listed in Add/Remove
  // Programs.
  packages: [
    { id: "atlas-data", optional: true },
    { id: "atlas-terrain", optional: true },
    { id: "atlas-hydro", optional: true },
    { id: "atlas-history", optional: true },
    { id: "atlas-places", optional: true },
    { id: "atlas-businesses", optional: true },
    // One optional disc per catalog edition (catalog.ts).
    ...EDITIONS.map((e) => ({ id: e.id, optional: true as const })),
  ],
  module: () => import("./index.ts"),
};
