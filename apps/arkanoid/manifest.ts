// Arkanoid ships as a twin pair sharing this directory:
//   wallpaperManifest — kind:'wallpaper', desktop playfield (index.js).
//   appManifest       — kind:'app',  windowed (app.js). Claims the
//                       short URL scheme `arkanoid:` for the windowed
//                       app. See sdk/system/urls.js.
export const wallpaperManifest = {
  label: "Arkanoid",
  kind: "wallpaper",
  category: "wallpaper",
  icon: "px-gamepad",
  module: () => import("./index.ts"),
};

export const appManifest = {
  label: "Arkanoid",
  kind: "app",
  category: "game-beta",
  icon: "px-gamepad",
  description: "Arkanoid brick-breaker game.",
  keywords: ["arkanoid", "breakout", "brick", "paddle", "ball", "arcade", "game"],
  help: "apps/arkanoid/help.md",
  scheme: "arkanoid",
  module: () => import("./app.ts"),
};
