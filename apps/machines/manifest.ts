import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Machines",
  kind: "app",
  category: "legacy",
  icon: "px-monitor",
  description:
    "Run virtual machines — a library of guest OSes (x86 via v86; x86-64, aarch64 and riscv64 via QEMU).",
  credits: [CREDITS.v86, CREDITS.qemu, CREDITS.basiliskIi, CREDITS.miniVmac, CREDITS.tinyEmu],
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
  packages: [{ id: "system75", optional: true }],
  help: "apps/machines/help.md",
  module: () => import("./index.ts"),
};
