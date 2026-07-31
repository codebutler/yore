export const manifest = {
  label: "Display",
  kind: "app",
  category: "setting", // lives in /System/Settings
  icon: "px-monitor",
  description: "Window effects, snap-to-grid, and other display preferences.",
  keywords: [
    "display",
    "settings",
    "preferences",
    "effects",
    "wobbly",
    "burn",
    "genie",
    "cube",
    "snap",
    "grid",
    "compiz",
  ],
  help: "js/apps/settings-display/help.md",
  module: () => import("./index.ts"),
};
