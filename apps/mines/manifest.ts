// Mines ships as a twin pair sharing this directory:
//   wallpaperManifest — kind:'wallpaper', desktop playfield (index.js).
//   appManifest       — kind:'app',  windowed (app.js). Claims the
//                       short URL scheme `mines:` for the windowed
//                       app. See sdk/system/urls.js.
export const wallpaperManifest = {
  label: "Mines",
  kind: "wallpaper",
  category: "wallpaper",
  icon: "px-bomb",
  module: () => import("./index.ts"),
};

export const appManifest = {
  label: "Mines",
  kind: "app",
  category: "game-beta",
  icon: "px-bomb",
  description: "Minesweeper puzzle game.",
  keywords: ["mines", "minesweeper", "puzzle", "bombs", "grid", "game"],
  help: "apps/mines/help.md",
  scheme: "mines",
  module: () => import("./app.ts"),
};
