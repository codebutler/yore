export const manifest = {
  label: "Maps",
  kind: "app",
  category: "tool",
  icon: "px-globe",
  description:
    "Road atlas of the continental US — pan/zoom, pushpins, and a highway route planner with mileage.",
  keywords: [
    "map",
    "maps",
    "atlas",
    "route",
    "directions",
    "trip",
    "highway",
    "city",
    "navigation",
    "pushpin",
  ],
  module: () => import("./index.js"),
};
