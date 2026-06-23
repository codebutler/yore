export const manifest = {
  label: "Glider",
  kind: "app",
  category: "game-beta",
  icon: "px-home",
  description: "Paper-airplane house-traversal game inspired by the 1988 Mac original.",
  keywords: ["glider", "paper airplane", "house", "arcade", "game"],
  help: "js/apps/glider/help.md",
  module: () => import("./index.js"),
};
