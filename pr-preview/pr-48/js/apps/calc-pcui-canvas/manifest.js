export const manifest = {
  label: "Calc (canvas)",
  kind: "app",
  category: "tool",
  icon: "px-calculator",
  description:
    "Calculator — POC for the pc-ui canvas backend (same component as Calc (pc-ui), painted to a <canvas>).",
  keywords: ["calculator", "math", "pc-ui", "canvas", "poc"],
  module: () => import("./index.js"),
};
