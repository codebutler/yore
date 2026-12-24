// The file picker as a program of its own, for programs that are not Yore's:
// where each app is a program of the computer's (Linux), the desktop's portal
// asks it for a file on their behalf. Yore's own apps open the same picker in
// their own process.
export const manifest = {
  label: "File Picker",
  kind: "app",
  category: "system",
  startMenu: false,
  icon: "px-folder",
  description: "Picks files for other programs.",
  module: () => import("./index.ts"),
  scripting: () => import("./scripting.ts"),
  verbs: {
    choose: {
      description:
        "Let the user pick files, a folder, or where to save; returns the paths, or null.",
    },
    cancel: { description: "Close a picker that is still open, by its id.", raises: false },
  },
};
