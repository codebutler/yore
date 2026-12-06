import { CREDITS } from "../../sdk/system/apps/credits.ts";

// DOOM (chocolate-doom wasm vendored under vendor/doom/). Single
// windowed app — no wallpaper twin; the engine takes too much canvas
// real estate to read at desktop scale. YoreNet deathmatch will plug into
// the existing Trystero stack via a WebSocket polyfill (see
// apps/doom/net.js once it lands).
export const manifest = {
  label: "DOOM",
  kind: "app",
  category: "legacy",
  icon: "px-gun",
  description: "DOOM (chocolate-doom WASM port).",
  credits: [CREDITS.chocolateDoom],
  keywords: ["doom", "fps", "shooter", "first person", "demons", "id software", "game"],
  help: "apps/doom/help.md",
  module: () => import("./index.ts"),
};
