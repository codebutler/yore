// Snake ships as a twin pair sharing this directory:
//   wallpaperManifest — kind:'game', full-screen takeover (index.js).
//   appManifest       — kind:'app',  windowed (app.js). Claims the
//                       short URL scheme so `snake:` opens the windowed
//                       app, not the takeover. See js/url-schemes.js.
export const wallpaperManifest = {
  label: "Snake",
  kind: "game",
  category: "wallpaper",
  icon: "px-spiral",
  module: () => import("./index.js"),
};

export const appManifest = {
  label: "Snake",
  kind: "app",
  category: "game-beta",
  icon: "px-spiral",
  description: "Classic snake game in a window.",
  keywords: ["snake", "nibbles", "arcade", "classic", "game"],
  help: "js/apps/snake/help.md",
  scheme: "snake",
  module: () => import("./app.js"),
};
