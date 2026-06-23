// Walls ships as a twin pair sharing this directory:
//   wallpaperManifest — kind:'game', full-screen takeover (index.js).
//   appManifest       — kind:'app',  windowed (app.js). Claims the
//                       short URL scheme `walls:` for the windowed
//                       app. See js/url-schemes.js.
export const wallpaperManifest = {
  label: "Walls",
  kind: "game",
  category: "wallpaper",
  icon: "px-volleyball",
  module: () => import("./index.js"),
};

export const appManifest = {
  label: "Walls",
  kind: "app",
  category: "game-beta",
  icon: "px-volleyball",
  description: "Pong-style paddle game.",
  keywords: ["walls", "pong", "paddle", "ball", "arcade", "game"],
  help: "js/apps/walls/help.md",
  scheme: "walls",
  module: () => import("./app.js"),
};
