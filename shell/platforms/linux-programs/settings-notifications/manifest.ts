// The notification settings of a computer the desktop runs itself.
export const manifest = {
  label: "Notifications",
  kind: "app",
  category: "setting",
  icon: "px-bell",
  description: "Read what programs told you, and choose which of them may.",
  keywords: ["notifications", "do not disturb", "quiet", "notices", "history", "alerts", "mute"],
  help: "shell/platforms/linux-programs/settings-notifications/help.md",
  module: () => import("./index.ts"),
};
