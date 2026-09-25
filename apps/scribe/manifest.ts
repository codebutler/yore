export const manifest = {
  label: "Scribe",
  kind: "app",
  category: "system",
  icon: "px-script",
  fileIcon: "px-script",
  description: "Edit and run Wren scripts. Editor + REPL in one window.",
  help: "js/apps/scribe/help.md",
  keywords: ["scribe", "script", "wren", "editor", "repl", "code", "run", "applescript"],
  opens: ["wren"],
  creates: [
    {
      label: "Wren Script",
      type: "wren",
      defaultName: "Untitled.wren",
      defaultRecord: { type: "wren", creator: "scribe", body: "" },
    },
  ],
  module: () => import("./index.ts"),
};
