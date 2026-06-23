// Combined Task Manager + Bus Monitor + Registry Editor. Three tabs:
// Processes (Quit / Kill), Bus (event log + property browser),
// Registry (localStorage editor).
export const manifest = {
  label: "Internals",
  kind: "app",
  category: "system",
  icon: "px-cpu",
  description: "Task manager, event bus monitor, and registry editor.",
  keywords: [
    "task manager",
    "processes",
    "monitor",
    "system",
    "registry",
    "debug",
    "internals",
    "bus",
    "activity",
  ],
  help: "js/apps/internals/help.md",
  module: () => import("./index.js"),
};
