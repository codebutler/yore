export const manifest = {
  label: "Reversi",
  kind: "app",
  category: "game-beta",
  icon: "px-target",
  description: "Reversi (Othello) board game.",
  keywords: ["reversi", "othello", "board game", "strategy", "game"],
  help: "js/apps/reversi/help.md",
  module: () => import("./index.js"),
};
