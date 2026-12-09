import { CREDITS } from "../../sdk/system/apps/credits.ts";

// ScummVM (upstream emscripten port vendored under vendor/scummvm/).
// Single windowed app following the DOOM pattern: picker overlay → boot
// the wasm with the chosen freeware game. Engines compiled in: sky,
// queen, lure — the three officially-freeware adventures ScummVM
// redistributes (game data vendored under vendor/scummvm/games/).
export const manifest = {
  label: "ScummVM",
  kind: "app",
  category: "legacy",
  icon: "px-castle",
  description: "Classic point-and-click adventures (ScummVM WASM port).",
  credits: [CREDITS.scummvm],
  keywords: [
    "scummvm",
    "adventure",
    "point and click",
    "beneath a steel sky",
    "flight of the amazon queen",
    "lure of the temptress",
    "game",
  ],
  help: "apps/scummvm/help.md",
  module: () => import("./index.ts"),
};
