// WASM-4 — the open-source fantasy console (wasm4.org, ISC license).
// Cartridges are tiny self-contained .wasm files; the runtime is vendored
// under vendor/wasm4/. This manifest is pure data so importing it stays
// cheap at boot.

export const manifest = {
  label: "WASM-4",
  kind: "app",
  category: "game",
  icon: "px-wasm4",
  description: "WASM-4 fantasy console — play tiny cartridge games.",
  keywords: ["wasm4", "wasm-4", "fantasy", "console", "cartridge", "wasm", "game", "retro"],
  help: "js/apps/wasm4/help.md",
  module: () => import("./index.js"),
};
