// The owner's notes on Yore's own design, taken with a key anywhere on the
// desktop (shell/design-notes/). A tool, not a product: Run finds it, the Start
// menu does not list it.
export const manifest = {
  label: "Design Notes",
  kind: "app",
  category: "accessories",
  startMenu: false,
  icon: "px-message",
  description: "Point at anything on the screen and say what you think of it.",
  keywords: ["feedback", "design", "note", "notes", "comment", "review"],
  help: "apps/design-notes/help.md",
  module: () => import("./index.ts"),
};
