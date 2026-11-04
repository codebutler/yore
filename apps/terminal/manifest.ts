export const manifest = {
  label: "Terminal",
  kind: "app",
  category: "system",
  icon: "px-terminal",
  description: "A real terminal — BusyBox ash running wasm coreutils over the VFS.",
  keywords: ["terminal", "shell", "cli", "bash", "console", "command", "prompt"],
  module: () => import("./index.ts"),
};
