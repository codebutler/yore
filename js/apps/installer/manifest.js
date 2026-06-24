export const manifest = {
  label: "Setup",
  kind: "app",
  category: "tool",
  icon: "px-cd",
  description: "Installs disc packages on demand.",
  keywords: ["setup", "install", "installer", "disc", "package"],
  // No `hidden` field — start-menu.js reads /Apps from VFS and has no
  // hidden-filter mechanism. A Setup entry in /Apps/Tools is harmless.
  module: () => import("./index.js"),
};
