export const manifest = {
  label: "Linux",
  kind: "app",
  category: "legacy",
  icon: "px-linux",
  description: "Debian Linux and the nix-wasm MMU and NOMMU engines.",
  keywords: ["linux", "kernel", "busybox", "shell", "9p", "unix", "wasm", "terminal"],
  help: "apps/linux/help.md",
  packages: ["linux", "linux-debian"],
  module: () => import("./index.ts"),
};
