export const manifest = {
  label: "Sync",
  kind: "app",
  category: "setting",
  icon: "px-sync",
  scheme: "sync",
  description: "Synced folders over YoreNet.",
  keywords: ["sync", "folder", "dropbox", "settings", "yorenet", "p2p", "share"],
  help: "js/apps/settings-sync/help.md",
  module: () => import("./index.ts"),
};
