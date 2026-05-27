export const manifest = {
  label: "Page",
  kind: "app",
  category: "work",
  icon: "px-pen-square",
  fileIcon: "px-file-text",
  description: "Rich-text word processor.",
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
  module: () => import("./index.js"),
};
