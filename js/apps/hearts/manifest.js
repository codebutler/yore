export const manifest = {
  label: "Hearts",
  kind: "app",
  category: "game-beta",
  icon: "px-heart",
  description: "Hearts card game.",
  keywords: ["hearts", "cards", "trick-taking", "card game", "game"],
  help: "js/apps/hearts/help.md",
  module: () => import("./index.js"),
};
