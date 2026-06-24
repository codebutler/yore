export const manifest = {
  label: "Linux",
  kind: "app",
  category: "system",
  icon: "px-linux",
  description: "A real Linux kernel (BusyBox) over pc's VFS, mounted at /mnt/pc via 9P.",
  keywords: ["linux", "kernel", "busybox", "shell", "9p", "unix", "wasm", "terminal"],
  help: "js/apps/linux/help.md",
  module: () => import("./index.js"),
};
