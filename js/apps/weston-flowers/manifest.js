export const manifest = {
  label: "Weston Flowers",
  kind: "app",
  category: "system",
  icon: "px-paint-brush",
  description:
    "Run weston-flowers — the real upstream weston cairo demo — as a guest Wayland GUI app inside Linux. Boots Linux automatically if needed.",
  keywords: ["wayland", "linux", "weston", "flowers", "cairo", "gui", "greenfield"],
  module: () => import("./index.js"),
};
