export const manifest = {
  label: "Calc (pcfn Solid universal)",
  kind: "app",
  category: "tool",
  icon: "px-calculator",
  description: "Calculator using pcfn function-component arch (Solid stock renderer).",
  keywords: ["calculator", "math", "pcfn", "solid", "comparison"],
  module: () => import("./index.js"),
};
