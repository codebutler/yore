export const manifest = {
  label: "Add/Remove Programs",
  kind: "app",
  category: "setting", // lives in /System/Settings
  icon: "px-cd",
  description: "Install, update, and remove disc packages.",
  keywords: [
    "add",
    "remove",
    "programs",
    "packages",
    "install",
    "uninstall",
    "update",
    "disc",
    "settings",
    "control panel",
  ],
  help: "js/apps/settings-packages/help.md",
  module: () => import("./index.ts"),
};
