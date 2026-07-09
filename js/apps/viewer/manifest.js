export const manifest = {
  label: "Viewer",
  kind: "app",
  category: "tool",
  icon: "px-sunglasses",
  fileIcon: "px-file-text",
  description: "PDF document viewer.",
  keywords: ["pdf", "document", "reader", "preview", "acrobat", "view", "book"],
  openMimes: ["application/pdf"],
  openExts: ["pdf"],
  help: "js/apps/viewer/help.md",
  module: () => import("./index.ts"),
};
