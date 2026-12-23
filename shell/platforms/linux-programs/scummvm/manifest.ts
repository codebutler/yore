import { CREDITS } from "../../../../sdk/system/apps/credits.ts";

// ScummVM on Linux: the system's own, which Yore's app keeps the games of.
// What it is elsewhere is apps/scummvm; its settings and saved games are used.
export const manifest = {
  label: "ScummVM",
  kind: "app",
  category: "legacy",
  icon: "px-castle",
  description: "Classic adventure games, each in a window of its own.",
  credits: [CREDITS.scummvmProgram],
  // The three that came with Yore: free games.
  content: ["vendor/scummvm/games/"],
  keywords: [
    "scummvm",
    "adventure",
    "point and click",
    "beneath a steel sky",
    "flight of the amazon queen",
    "lure of the temptress",
    "game",
  ],
  help: "shell/platforms/linux-programs/scummvm/help.md",
  module: () => import("./index.ts"),
};
