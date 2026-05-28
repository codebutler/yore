export const manifest = {
  label: "Calc (pcfn React)",
  kind: "app",
  category: "tool",
  icon: "px-calculator",
  description: "Calculator using pcfn arch on React 19 + react-dom.",
  keywords: ["calculator", "math", "pcfn", "react", "comparison"],
  module: () => import("./index.js"),
};
