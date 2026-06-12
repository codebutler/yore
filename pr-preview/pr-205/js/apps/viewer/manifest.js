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
  module: () => import("./index.js"),
};
