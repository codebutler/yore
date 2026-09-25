// Tetris is app-only (no wallpaper twin). Claims the short URL scheme
// `tetris:` so links open the windowed app. See sdk/system/urls.js.
export const appManifest = {
  label: "Tetris",
  kind: "app",
  category: "game-beta",
  icon: "px-blocks",
  description: "Tetris falling-blocks puzzle.",
  keywords: ["tetris", "blocks", "falling", "puzzle", "tetrominoes", "arcade", "game"],
  help: "js/apps/tetris/help.md",
  scheme: "tetris",
  module: () => import("./app.ts"),
};
