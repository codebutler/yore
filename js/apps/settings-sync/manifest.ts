export const manifest = {
  label: "Sync",
  kind: "app",
  category: "setting",
  icon: "px-sync",
  scheme: "sync",
  description: "Synced folders over the peer-to-peer network.",
  keywords: ["sync", "folder", "dropbox", "settings", "p2p", "share"],
  help: "js/apps/settings-sync/help.md",
  module: () => import("./index.ts"),
};
