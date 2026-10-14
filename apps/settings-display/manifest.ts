export const manifest = {
  label: "Appearance",
  // Previous label — VFS still stats `/System/Settings/Display.app` as an
  // unlisted alias so Quick Launch / desktop pins from before the rename
  // keep resolving. See `formerLabels` on AppManifest + `appEntries()`.
  formerLabels: ["Display"],
  kind: "app",
  category: "setting", // lives in /System/Settings
  icon: "px-monitor",
  description:
    "Accent color, monospace font, desktop picture, window effects, and other appearance preferences.",
  keywords: [
    "appearance",
    "display",
    "accent",
    "color",
    "theme",
    "font",
    "monospace",
    "terminal",
    "code editor",
    "settings",
    "preferences",
    "effects",
    "wobbly",
    "burn",
    "snap",
    "dust",
    "thanos",
    "fade",
    "genie",
    "cube",
    "snap",
    "grid",
    "compiz",
    "sounds",
    "wallpaper",
    "desktop picture",
    "background",
  ],
  help: "apps/settings-display/help.md",
  module: () => import("./index.ts"),
};
