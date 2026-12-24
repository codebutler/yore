// The Print dialog as a program of its own, for programs that are not Yore's:
// the desktop's portal asks it how they print. Yore's own apps open the same
// dialog in their own process.
export const manifest = {
  label: "Print",
  kind: "app",
  category: "system",
  startMenu: false,
  icon: "px-printer",
  description: "Asks how other programs print.",
  module: () => import("./index.ts"),
  scripting: () => import("./scripting.ts"),
  verbs: {
    ask: {
      description:
        "Let the user choose a printer, or a PDF, and how to print; returns the choice, or null.",
    },
    cancel: { description: "Close a dialog that is still open, by its id.", raises: false },
  },
};
