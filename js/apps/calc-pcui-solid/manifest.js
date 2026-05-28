export const manifest = {
  label: "Calc (pc-ui Solid)",
  kind: "app",
  category: "tool",
  icon: "px-calculator",
  description: "Calculator using the pc-ui primitive library (Solid backend).",
  keywords: ["calculator", "math", "pc-ui", "solid", "comparison"],
  module: () => import("./index.js"),
};
