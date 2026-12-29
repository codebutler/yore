// The displays of a computer the desktop runs itself.
export const manifest = {
  label: "Displays",
  kind: "app",
  category: "setting",
  icon: "px-tv",
  description:
    "Arrange the displays, and choose their resolution, scale and rotation. The screen reader.",
  keywords: [
    "displays",
    "display",
    "monitor",
    "screen",
    "resolution",
    "refresh rate",
    "scale",
    "zoom",
    "rotation",
    "screen reader",
    "orca",
    "accessibility",
    "blind",
    "settings",
  ],
  help: "shell/platforms/linux-programs/settings-displays/help.md",
  module: () => import("./index.ts"),
};
