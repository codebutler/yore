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
  module: () => import("./index.js"),
};
