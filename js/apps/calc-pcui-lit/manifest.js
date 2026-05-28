export const manifest = {
  label: "Calc (pc-ui Lit)",
  kind: "app",
  category: "tool",
  icon: "px-calculator",
  description: "Calculator using the pc-ui primitive library (Lit backend).",
  keywords: ["calculator", "math", "pc-ui", "lit", "comparison"],
  module: () => import("./index.js"),
};
