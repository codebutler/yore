export const manifest = {
  label: "Clock (pcfn React)",
  kind: "app",
  category: "tool",
  icon: "px-clock",
  description: "Clock using pcfn arch on React 19 + react-dom.",
  keywords: ["clock", "time", "pcfn", "react", "comparison"],
  module: () => import("./index.js"),
};
