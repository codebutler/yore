import { CREDITS } from "../../../../sdk/system/apps/credits.ts";

// Yore's own engine for Windows programs (apps/berrrywine/engine.ts), for what
// the system's Wine does not run: on ARM, the 16-bit programs of Windows 3.1.
// Berrrywine hands them over; by itself it opens nothing.
export const manifest = {
  label: "Berrrywine Classic",
  kind: "app",
  category: "legacy",
  startMenu: false,
  icon: "px-wine",
  description: "Runs programs for Windows 3.1 where Wine cannot.",
  credits: [CREDITS.berrryWine, CREDITS.wineFonts, CREDITS.webaudioTinysynth],
  module: () => import("./index.ts"),
  scripting: () => import("./scripting.ts"),
  verbs: {
    openProgram: {
      description: "Run a program for Windows 3.1, by its path.",
      args: {
        path: { type: "string" },
        demo: { type: "string", optional: true },
      },
    },
  },
};
