// ScummVM (upstream emscripten port vendored under vendor/scummvm/).
// Single windowed app following the DOOM pattern: picker overlay → boot
// the wasm with the chosen freeware game. Engines compiled in: sky,
// queen, lure — the three officially-freeware adventures ScummVM
// redistributes (game data vendored under vendor/scummvm/games/).
export const manifest = {
  label: "ScummVM",
  kind: "app",
  category: "game",
  icon: "px-castle",
  description: "Classic point-and-click adventures (ScummVM WASM port).",
  keywords: [
    "scummvm",
    "adventure",
    "point and click",
    "beneath a steel sky",
    "flight of the amazon queen",
    "lure of the temptress",
    "game",
  ],
  help: "js/apps/scummvm/help.md",
  module: () => import("./index.js"),
};
