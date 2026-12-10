import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Help",
  kind: "app",
  category: "system",
  icon: "px-book",
  description: "Help center — per-app guides plus auto-generated developer reference docs.",
  credits: [CREDITS.marked, CREDITS.wrenDocs],
  keywords: ["help", "docs", "documentation", "manual", "guide", "reference", "about", "support"],
  module: () => import("./index.ts"),
  worker: new URL("./index.ts", import.meta.url).href,
};
