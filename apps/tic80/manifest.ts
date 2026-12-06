import { CREDITS } from "../../sdk/system/apps/credits.ts";

// TIC-80 — the nesbox fantasy console (tic80.com), official Emscripten
// browser build vendored under vendor/tic80/. Boots straight into the
// TIC-80 console: load/run carts, surf, or make games with the built-in
// code/sprite/map/SFX editors. engine.ts owns the wasm + canvas binding;
// this manifest is pure data so importing it at boot stays cheap.

export const manifest = {
  label: "TIC-80",
  kind: "app",
  category: "legacy",
  icon: "px-tic80",
  description: "TIC-80 fantasy computer — play, make, and share tiny games.",
  credits: [CREDITS.tic80],
  keywords: ["tic-80", "tic80", "fantasy", "console", "cartridge", "lua", "game", "retro"],
  // .tic cartridges auto-route here (loaded + run in the console).
  openExts: ["tic"],
  help: "apps/tic80/help.md",
  module: () => import("./index.ts"),
};
