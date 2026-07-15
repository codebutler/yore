export const manifest = {
  label: "Flash",
  kind: "app",
  category: "legacy",
  icon: "px-zap",
  description: "Runs .swf Flash movies/games — Ruffle (Flash Player emulator) in WebAssembly.",
  keywords: ["flash", "swf", "shockwave", "ruffle", "emulator", "retro", "animation", "game"],
  openExts: ["swf"],
  secondaryOpens: [{ type: "file", ext: ["spl"] }],
  help: "js/apps/flash/help.md",
  module: () => import("./index.ts"),
};
