export const manifest = {
  label: "Chopper",
  kind: "app",
  category: "game-beta",
  icon: "px-gamepad",
  description:
    "Side-scrolling helicopter combat game (Armor Alley homage). Single-player vs AI or YoreNet multiplayer.",
  keywords: ["chopper", "helicopter", "armor alley", "combat", "shooter", "game", "multiplayer"],
  help: "js/apps/chopper/help.md",
  module: () => import("./index.ts"),
};
