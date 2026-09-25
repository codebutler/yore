export const manifest = {
  label: "Linux",
  kind: "app",
  category: "legacy",
  icon: "px-linux",
  description: "Linux with selectable MMU and NOMMU modes over YoreFS via 9P.",
  keywords: ["linux", "kernel", "busybox", "shell", "9p", "unix", "wasm", "terminal"],
  help: "js/apps/linux/help.md",
  // The guest image is a channel package (sdk/system/packages/internal/registry.js `linux`); declaring
  // it here makes Add/Remove Programs list it under this app and ownerOfPackage("linux")
  // resolve to "linux". The boot path still installs/updates it via linux-channel.js.
  packages: ["linux"],
  module: () => import("./index.ts"),
};
