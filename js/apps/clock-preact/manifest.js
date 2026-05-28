// Preact + htm variant of clock — kept side-by-side with the Van version
// (and the original-vanilla in git history) for direct framework
// comparison during the exploration.

export const manifest = {
  label: "Clock (Preact)",
  kind: "app",
  category: "tool",
  icon: "px-clock",
  description: "Clock built with Preact + htm (function components, hooks).",
  keywords: ["clock", "time", "preact", "htm", "comparison"],
  module: () => import("./index.js"),
};
