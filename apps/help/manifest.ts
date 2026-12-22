import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Help",
  kind: "app",
  category: "system",
  icon: "px-book",
  description: "Help center — per-app guides plus auto-generated developer reference docs.",
  credits: [CREDITS.marked, CREDITS.wrenDocs],
  // What Help reads by path (store.ts, wren-store.ts): a packaged Help
  // carries it (build-app.test.ts opens every page through only that).
  content: [
    "README.md",
    "apps/help/sdk-index.json",
    "docs/buzz-scripting.md",
    "docs/cross-app-scripting.md",
    "docs/dosbox-fs.md",
    "docs/linux.md",
    "docs/terminal.md",
    "docs/wren/index.md",
    "docs/wren/core/",
    "docs/wren/guide/",
    "vendor/wren-docs/src/",
  ],
  keywords: ["help", "docs", "documentation", "manual", "guide", "reference", "about", "support"],
  module: () => import("./index.ts"),
  worker: new URL("./index.ts", import.meta.url).href,
};
