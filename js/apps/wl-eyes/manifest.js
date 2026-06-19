export const manifest = {
  label: "Wayland Eyes",
  kind: "app",
  category: "system",
  icon: "px-eye",
  description:
    "Run wl-eyes as a guest Wayland GUI app inside Linux. Boots Linux automatically if needed.",
  keywords: ["wayland", "linux", "eyes", "gui", "wl-eyes", "greenfield"],
  module: () => import("./index.js"),
};
