export const manifest = {
  label: "Clock (pc-ui)",
  kind: "app",
  category: "tool",
  icon: "px-clock",
  description: "Clock — proof of concept for the pc-ui framework (Solid + pc-ui-dom).",
  keywords: ["clock", "time", "pc-ui", "poc"],
  module: () => import("./index.js"),
};
