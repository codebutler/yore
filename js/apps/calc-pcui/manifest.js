export const manifest = {
  label: "Calc (pc-ui)",
  kind: "app",
  category: "tool",
  icon: "px-calculator",
  description: "Calculator — proof of concept for the pc-ui framework (Solid + pc-ui-dom).",
  keywords: ["calculator", "math", "pc-ui", "poc"],
  module: () => import("./index.js"),
};
