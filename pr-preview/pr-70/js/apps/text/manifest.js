export const manifest = {
  label: "Text",
  kind: "app",
  category: "tool",
  icon: "px-file-text",
  fileIcon: "px-file-text",
  description: "Plain-text editor.",
  keywords: ["editor", "text", "txt", "notepad", "plain text", "code", "edit"],
  opens: ["txt"],
  creates: [
    {
      label: "Text",
      type: "txt",
      defaultName: "Untitled.txt",
      defaultRecord: { type: "txt", creator: "text", body: "" },
    },
  ],
  module: () => import("./index.js"),
};
