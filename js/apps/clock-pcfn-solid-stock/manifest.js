export const manifest = {
  label: "Clock (pcfn Solid stock)",
  kind: "app",
  category: "tool",
  icon: "px-clock",
  description: "Clock using pcfn function-component arch (Solid stock renderer).",
  keywords: ["clock", "time", "pcfn", "solid", "comparison"],
  module: () => import("./index.js"),
};
