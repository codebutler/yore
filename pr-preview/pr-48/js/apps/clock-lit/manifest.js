// Lit variant of clock — kept side-by-side with the Van + Preact + original
// vanilla versions for direct framework comparison during the exploration.

export const manifest = {
  label: "Clock (Lit)",
  kind: "app",
  category: "tool",
  icon: "px-clock",
  description: "Clock built with Lit (LitElement + reactive properties + html template).",
  keywords: ["clock", "time", "lit", "comparison"],
  module: () => import("./index.js"),
};
