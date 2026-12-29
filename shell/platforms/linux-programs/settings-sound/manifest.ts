// The sound settings of a computer the desktop runs itself.
export const manifest = {
  label: "Sound",
  kind: "app",
  category: "setting",
  icon: "px-volume",
  description: "Choose what plays and what listens, and how loud each program is.",
  keywords: ["sound", "volume", "audio", "speakers", "headphones", "microphone", "balance", "mute"],
  help: "shell/platforms/linux-programs/settings-sound/help.md",
  module: () => import("./index.ts"),
};
