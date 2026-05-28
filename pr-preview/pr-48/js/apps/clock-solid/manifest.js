// Solid variant of clock — kept side-by-side with the Van + Preact + Lit +
// original vanilla versions for direct framework comparison during the
// exploration.

export const manifest = {
  label: "Clock (Solid)",
  kind: "app",
  category: "tool",
  icon: "px-clock",
  description: "Clock built with Solid + solid-js/html (signals, fine-grained reactivity).",
  keywords: ["clock", "time", "solid", "comparison"],
  module: () => import("./index.js"),
};
