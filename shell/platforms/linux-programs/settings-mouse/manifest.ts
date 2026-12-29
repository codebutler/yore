// The mouse and touchpad settings of a computer the desktop runs itself.
export const manifest = {
  label: "Mouse & Touchpad",
  kind: "app",
  category: "setting",
  icon: "px-mouse",
  description: "Choose how fast the pointer moves, and how it clicks and scrolls.",
  keywords: ["mouse", "touchpad", "trackpad", "pointer", "scroll", "tap", "speed", "settings"],
  help: "shell/platforms/linux-programs/settings-mouse/help.md",
  module: () => import("./index.ts"),
};
