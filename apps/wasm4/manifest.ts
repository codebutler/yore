import { CREDITS } from "../../sdk/system/apps/credits.ts";

// WASM-4 — the open-source fantasy console (wasm4.org, ISC license).
// Cartridges are tiny self-contained .wasm files; the runtime is vendored
// under vendor/wasm4/. This manifest is pure data so importing it stays
// cheap at boot.

export const manifest = {
  label: "WASM-4",
  kind: "app",
  category: "legacy",
  icon: "px-wasm4",
  description: "WASM-4 fantasy console — play tiny cartridge games.",
  credits: [CREDITS.wasm4],
  keywords: ["wasm4", "wasm-4", "fantasy", "console", "cartridge", "wasm", "game", "retro"],
  help: "apps/wasm4/help.md",
  module: () => import("./index.ts"),
};
