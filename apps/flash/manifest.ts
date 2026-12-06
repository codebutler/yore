import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Flash",
  kind: "app",
  category: "legacy",
  icon: "px-zap",
  description:
    "Runs .swf Flash movies/games — browse the Internet Archive's Flash Games catalog or open your own; Ruffle (Flash Player emulator) in WebAssembly.",
  credits: [CREDITS.ruffle],
  keywords: [
    "flash",
    "swf",
    "shockwave",
    "ruffle",
    "emulator",
    "retro",
    "animation",
    "game",
    "games",
    "catalog",
    "archive",
  ],
  openExts: ["swf"],
  secondaryOpens: [{ type: "file", ext: ["spl"] }],
  help: "apps/flash/help.md",
  module: () => import("./index.ts"),
};
