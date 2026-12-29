// What waits to be printed. The Print dialog beside it (print-dialog.ts) is
// each program's own.
export const manifest = {
  label: "Print Queue",
  kind: "app",
  category: "setting",
  icon: "px-printer",
  description: "See what is being printed, and cancel it.",
  keywords: ["printer", "printing", "print jobs", "paper", "cancel"],
  help: "shell/platforms/linux-programs/printing/help.md",
  module: () => import("./index.ts"),
};
