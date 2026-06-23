export const manifest = {
  label: "Solitaire",
  kind: "app", // launch semantics: windowed
  category: "game-beta", // listing placement: /Apps/Games/Beta
  icon: "px-spade",
  description: "Klondike solitaire card game.",
  keywords: ["solitaire", "cards", "klondike", "patience", "card game", "game"],
  help: "js/apps/solitaire/help.md",
  module: () => import("./index.js"),
};
