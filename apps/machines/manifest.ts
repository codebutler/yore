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
  // System 7.5's disk, and the discs a machine's CD menu inserts (tools-discs.ts).
  packages: [
    { id: "system75", optional: true },
    {
      id: "virtio-win",
      optional: true,
      description:
        "Red Hat’s signed drivers for the graphics, network and disk QEMU gives a Windows guest.",
    },
    {
      id: "spice-guest-tools",
      optional: true,
      description: "The SPICE agent for Windows: a clipboard shared with the guest.",
    },
    {
      id: "vmware-tools",
      optional: true,
      description:
        "VMware Tools 10.0.12, the last for Windows 2000 to Server 2003: a mouse that needs no capture.",
    },
  ],
  help: "apps/machines/help.md",
  module: () => import("./index.ts"),
};
