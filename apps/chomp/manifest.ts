// Chomp ships as a twin pair sharing this directory:
//   wallpaperManifest — kind:'game', full-screen takeover (index.js).
//   appManifest       — kind:'app',  windowed (app.js). Claims the
//                       short URL scheme `chomp:` for the windowed
//                       app. See sdk/system/urls.js.
export const wallpaperManifest = {
  label: "Chomp",
  kind: "game",
  category: "wallpaper",
  icon: "px-ghost",
  module: () => import("./index.ts"),
};

export const appManifest = {
  label: "Chomp",
  kind: "app",
  category: "game-beta",
  icon: "px-ghost",
  description: "Pac-Man-style maze chase game.",
  keywords: ["chomp", "pacman", "pac-man", "arcade", "maze", "ghosts", "game"],
  help: "js/apps/chomp/help.md",
  scheme: "chomp",
  module: () => import("./app.ts"),
};
