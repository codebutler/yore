import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Page",
  kind: "app",
  category: "desk",
  icon: "px-pen-square",
  fileIcon: "px-file-text",
  description: "Rich-text word processor.",
  credits: [CREDITS.yjs, CREDITS.codemirrorState, CREDITS.jsPdf],
  help: "apps/page/help.md",
  keywords: [
    "word processor",
    "document",
    "writing",
    "doc",
    "rich text",
    "word",
    "page",
    "pages",
    "writer",
  ],
  opens: ["page"],
  creates: [
    {
      label: "Page",
      type: "page",
      defaultName: "New Page",
      defaultRecord: { type: "page", creator: "page", body: "<p></p>" },
    },
  ],
  module: () => import("./index.ts"),
  worker: new URL("./index.ts", import.meta.url).href,
};
