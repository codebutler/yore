// Pumpkin — PumpkinOS (Palm OS reimplementation with 68k emulation) compiled
// to WebAssembly. Single windowed app: Desktop mode (800×600) by default with
// a title-palette toggle to Handheld PDA mode (320×544 with Graffiti DIA).
import type { AppManifest } from "../../sdk/system/apps.ts";
import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest: AppManifest = {
  label: "Pumpkin",
  kind: "app",
  category: "legacy",
  icon: "px-pumpkin",
  description:
    "Palm OS in WebAssembly — PumpkinOS reimplementation with 68k emulation, Launcher, and Graffiti DIA.",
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
  help: "apps/pumpkin/help.md",
  module: () => import("./index.ts"),
};
