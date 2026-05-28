export const manifest = {
  label: "Clock (pcfn Preact)",
  kind: "app",
  category: "tool",
  icon: "px-clock",
  description: "Clock using pcfn arch on Preact + @preact/signals.",
  keywords: ["clock", "time", "pcfn", "preact", "comparison"],
  module: () => import("./index.js"),
};
