export const manifest = {
  label: "Tips",
  kind: "app",
  category: "system",
  icon: "px-lightbulb",
  description: "Tip of the Day — handy hints for getting the most out of the system.",
  help: "apps/tips/help.md",
  keywords: ["tip", "tips", "tip of the day", "hint", "did you know", "help", "welcome"],
  module: () => import("./index.ts"),
  // The program runs in its own worker (#1973): main keeps the window.
  worker: new URL("./index.ts", import.meta.url).href,
};
