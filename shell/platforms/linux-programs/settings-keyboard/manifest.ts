// The keyboard settings of a computer the desktop runs itself.
export const manifest = {
  label: "Keyboard",
  kind: "app",
  category: "setting",
  icon: "px-keyboard",
  description: "Choose the keyboard's layouts and how fast a held key repeats.",
  keywords: ["keyboard", "layout", "language", "repeat", "keys", "shortcuts", "settings", "input"],
  help: "shell/platforms/linux-programs/settings-keyboard/help.md",
  module: () => import("./index.ts"),
};
