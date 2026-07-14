export const manifest = {
  label: "Machines",
  kind: "app",
  category: "system",
  icon: "px-monitor",
  description: "Run virtual machines — a library of guest OSes (x86 via v86, x86-64 via QEMU).",
  keywords: [
    "vm",
    "virtual",
    "machine",
    "emulator",
    "virtualbox",
    "vmware",
    "v86",
    "qemu",
    "x86",
    "os",
  ],
  help: "js/apps/machines/help.md",
  // The qemu backend's engine+guest disc — optional: v86/Mini vMac profiles
  // work without it; the disc installs on first qemu-profile boot anyway.
  packages: [{ id: "qemu-x86_64", optional: true }],
  module: () => import("./index.ts"),
};
