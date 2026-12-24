import { CREDITS } from "../../../../sdk/system/apps/credits.ts";

// Berrrywine on Linux: the system's own Wine runs the programs, each with a
// drive C: of its own. What it is elsewhere is apps/berrrywine.
export const manifest = {
  label: "Berrrywine",
  kind: "app",
  category: "legacy",
  icon: "px-wine",
  description:
    "Runs Windows programs (.exe, .msi) — your own, or classic games and accessories from its catalog.",
  credits: [CREDITS.wineProgram, CREDITS.berrryWine],
  keywords: [
    "windows",
    "win98",
    "exe",
    "msi",
    "installer",
    "hlp",
    "winhelp",
    "wine",
    "program",
    "screensaver",
    "demos",
    "games",
    "solitaire",
    "skifree",
    "pinball",
  ],
  linux: {
    // Wine's own entry starts a program with all of the user's files, unasked.
    insteadOf: {
      wine: [
        "application/x-ms-dos-executable",
        "application/x-msdownload",
        "application/x-msi",
        "application/x-ms-shortcut",
        "application/x-bat",
        "application/x-mswinurl",
      ],
    },
  },
  openExts: ["exe", "scr", "hlp", "msi"],
  help: "shell/platforms/linux-programs/berrrywine/help.md",
  module: () => import("./index.ts"),
};
