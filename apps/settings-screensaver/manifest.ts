export const manifest = {
  label: "Screen Saver",
  kind: "app",
  category: "setting", // lives in /System/Settings
  icon: "px-settings-cog",
  description: "Pick which screensavers run when idle.",
  keywords: ["screensaver", "saver", "settings", "preferences", "display", "idle", "lockscreen"],
  help: "apps/settings-screensaver/help.md",
  module: () => import("./index.ts"),
  worker: new URL("./index.ts", import.meta.url).href,
};
