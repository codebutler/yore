// The Date & Time settings of a computer the desktop runs itself.
export const manifest = {
  label: "Date & Time",
  kind: "app",
  category: "setting",
  icon: "px-clock",
  description: "Choose the time zone, what sets the clock, and how it is written.",
  keywords: ["clock", "time", "date", "zone", "hours", "network", "settings", "calendar"],
  help: "shell/platforms/linux-programs/settings-clock/help.md",
  module: () => import("./index.ts"),
};
