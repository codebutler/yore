export const manifest = {
  label: "Sharing",
  kind: "app",
  category: "setting",
  icon: "px-pc-case",
  description: "Configure file and network sharing with peers.",
  keywords: ["sharing", "settings", "preferences", "network", "p2p", "name", "identity"],
  help: "js/apps/settings-sharing/help.md",
  module: () => import("./index.js"),
};
