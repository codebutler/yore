import { CREDITS } from "../../../../sdk/system/apps/credits.ts";

// Pumpkin on Linux: PumpkinOS built for this computer. What it is elsewhere is
// apps/pumpkin.
export const manifest = {
  label: "Pumpkin",
  kind: "app",
  category: "legacy",
  icon: "px-pumpkin",
  description: "Palm OS and its programs: the desktop of a Palm, or a handheld with Graffiti.",
  credits: [CREDITS.pumpkinOs],
  keywords: [
    "palm",
    "palmos",
    "pumpkin",
    "pumpkinos",
    "pda",
    "handheld",
    "68k",
    "prc",
    "pdb",
    "graffiti",
    "emulator",
    "retro",
  ],
  openExts: ["prc"],
  secondaryOpens: [{ type: "file", ext: ["pdb"] }],
  // The programs that came with Yore.
  content: ["vendor/pumpkin/prcs/apps/"],
  help: "shell/platforms/linux-programs/pumpkin/help.md",
  module: () => import("./index.ts"),
};
