import { CREDITS } from "../../../../sdk/system/apps/credits.ts";

// DOSBox on Linux: the system's own, which Yore's app keeps the games of. What
// it is elsewhere is apps/dosbox.
export const manifest = {
  label: "DOSBox",
  kind: "app",
  category: "legacy",
  icon: "px-dosbox",
  description: "Games and programs for DOS, each in a window of its own.",
  credits: [CREDITS.dosboxProgram],
  keywords: ["dos", "dosbox", "ms-dos", "emulator", "prompt", "retro", "command", "game"],
  openExts: ["com", "bat"],
  secondaryOpens: [{ type: "file", ext: ["zip", "exe"] }],
  help: "shell/platforms/linux-programs/dosbox/help.md",
  module: () => import("./index.ts"),
  scripting: () => import("./scripting.ts"),
  verbs: {
    openProgram: {
      description: "Run a DOS program or an archive of one, by its path.",
      args: {
        path: { type: "string" },
        name: { type: "string", optional: true },
        origName: { type: "string", optional: true },
      },
    },
  },
};
