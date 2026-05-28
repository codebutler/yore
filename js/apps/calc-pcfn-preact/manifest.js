export const manifest = {
  label: "Calc (pcfn Preact)",
  kind: "app",
  category: "tool",
  icon: "px-calculator",
  description: "Calculator using pcfn arch on Preact + @preact/signals.",
  keywords: ["calculator", "math", "pcfn", "preact", "comparison"],
  module: () => import("./index.js"),
};
