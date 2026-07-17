export const manifest = {
  label: "Machines",
  kind: "app",
  category: "legacy",
  icon: "px-monitor",
  description:
    "Run virtual machines — a library of guest OSes (x86 via v86; x86-64, aarch64 and riscv64 via QEMU).",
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
    "arm",
    "aarch64",
    "riscv",
    "os",
  ],
  // The aarch64/riscv64 QEMU targets are disc packages (#640) — optional, so
  // Add/Remove Programs lists them under Machines; first boot of an arch
  // profile installs the matching disc via ensureDisc.
  packages: [
    { id: "qemu-aarch64", optional: true },
    { id: "qemu-riscv64", optional: true },
  ],
  help: "js/apps/machines/help.md",
  module: () => import("./index.ts"),
};
