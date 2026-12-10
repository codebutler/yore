export const manifest = {
  label: "Disk Usage",
  kind: "app",
  category: "accessories",
  icon: "px-chart",
  description: "Analyze what's taking up space — folder sizes as a tree and a sunburst chart.",
  keywords: ["disk", "usage", "space", "storage", "baobab", "analyzer", "size", "du", "sunburst"],
  help: "apps/usage/help.md",
  module: () => import("./index.ts"),
  worker: new URL("./index.ts", import.meta.url).href,
};
