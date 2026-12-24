import { CREDITS } from "../../../../sdk/system/apps/credits.ts";

// Executor on Linux: the engine is a program of its own (packaging/arch/executor),
// and each Mac program's windows are windows of the desktop. What it is
// elsewhere is apps/executor.
export const manifest = {
  label: "Executor",
  kind: "app",
  category: "legacy",
  icon: "px-apple-finder",
  description: "Runs programs of the classic Mac OS (System 6 and 7), without one.",
  credits: [CREDITS.executor, CREDITS.executorApps],
  content: ["vendor/executor/apps/", "vendor/executor/appearance/", "apps/executor/icons/"],
  keywords: [
    "mac",
    "macintosh",
    "classic",
    "68k",
    "system 7",
    "executor",
    "ardi",
    "toolbox",
    "quickdraw",
    "emulator",
    "apple",
    "stuffit",
    "binhex",
  ],
  // Archives Archiver knows are its own first.
  openExts: ["sitx", "sea", "hqx", "cpt"],
  secondaryOpens: [{ ext: ["bin", "img", "dsk", "hfv", "hfs", "image", "toast", "sit"] }],
  help: "shell/platforms/linux-programs/executor/help.md",
  module: () => import("./index.ts"),
};
