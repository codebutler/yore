// Invaders ships as a twin pair sharing this directory:
//   wallpaperManifest — kind:'wallpaper', desktop playfield (index.js).
//   appManifest       — kind:'app',  windowed (app.js). Claims the
//                       short URL scheme `invaders:` for the windowed
//                       app. See sdk/system/urls.js.
export const wallpaperManifest = {
  label: "Invaders",
  kind: "wallpaper",
  category: "wallpaper",
  icon: "px-alien",
  module: () => import("./index.ts"),
};

export const appManifest = {
  label: "Invaders",
  kind: "app",
  category: "game-beta",
  icon: "px-alien",
  description: "Space Invaders shoot-em-up.",
  keywords: ["invaders", "space invaders", "shooter", "arcade", "aliens", "game"],
  help: "apps/invaders/help.md",
  scheme: "invaders",
  module: () => import("./app.ts"),
};
