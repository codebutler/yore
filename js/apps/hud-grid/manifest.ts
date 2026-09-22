export const manifest = {
  label: "HUD Grid",
  kind: "wallpaper",
  icon: "px-grid-2x2",
  help: "js/apps/hud-grid/help.md",
  module: () => import("./index.ts"),
};
