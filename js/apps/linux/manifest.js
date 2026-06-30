export const manifest = {
  label: "Linux",
  kind: "app",
  category: "system",
  icon: "px-linux",
  description: "A real Linux kernel (BusyBox) over pc's VFS, mounted at /mnt/pc via 9P.",
  keywords: ["linux", "kernel", "busybox", "shell", "9p", "unix", "wasm", "terminal"],
  help: "js/apps/linux/help.md",
  // The guest image is a channel package (js/packages/registry.js `linux`); declaring
  // it here makes Add/Remove Programs list it under this app and ownerOfPackage("linux")
  // resolve to "linux". The boot path still installs/updates it via linux-channel.js.
  packages: ["linux"],
  module: () => import("./index.js"),
};
