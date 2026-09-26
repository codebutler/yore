export const manifest = {
  label: "Help",
  kind: "app",
  category: "system",
  icon: "px-book",
  description: "Help center — per-app guides plus auto-generated developer reference docs.",
  keywords: ["help", "docs", "documentation", "manual", "guide", "reference", "about", "support"],
  module: () => import("./index.ts"),
};
