export const manifest = {
  label: "Linux",
  kind: "app",
  category: "system",
  icon: "px-terminal",
  description: "A real Linux kernel (BusyBox) over pc's VFS, mounted at /mnt/pc via 9P.",
  keywords: ["linux", "kernel", "busybox", "shell", "9p", "unix", "wasm", "terminal"],
  module: () => import("./index.js"),
};
