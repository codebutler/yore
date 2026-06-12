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
  module: () => import("./index.js"),
};
