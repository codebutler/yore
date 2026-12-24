// The Power settings of a computer the desktop runs itself.
export const manifest = {
  label: "Power",
  kind: "app",
  category: "setting",
  icon: "px-power",
  description: "Choose when the screen goes off and the computer sleeps.",
  keywords: ["power", "battery", "sleep", "suspend", "screen", "energy", "settings", "idle"],
  help: "shell/platforms/linux-programs/settings-power/help.md",
  module: () => import("./index.ts"),
};
