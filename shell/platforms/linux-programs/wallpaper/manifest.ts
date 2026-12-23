// The wallpapers and screen savers as a program: `yore-wallpaper <id>` runs
// one in a process of its own, and the desktop shows its window behind the
// icons or over everything. One that hangs or crashes takes nothing with it.
export const manifest = {
  label: "Wallpaper",
  kind: "app",
  category: "system",
  startMenu: false,
  icon: "px-image",
  description: "Draws a wallpaper or a screen saver.",
  module: () => import("./index.ts"),
};
