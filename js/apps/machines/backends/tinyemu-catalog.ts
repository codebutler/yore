// tinyemu-catalog.ts — gallery profiles for the TinyEMU (wasm) backend.
// `config` is BACKEND-PRIVATE (consumed only by tinyemu.ts): the RAM size and
// kernel command line. The engine + guest assets are fixed (all vendored under
// vendor/tinyemu/), so unlike v86/qemu there are no per-profile asset URLs to
// carry here — the backend resolves them from its own module URL.
//
// One profile: riscv64 busybox Linux, text console (console=hvc0). TinyEMU's
// only in-browser-viable machine is RISC-V — its x86 target is a host-only KVM
// wrapper (see vendor/tinyemu/SOURCE.md). The point of this backend (#645) is a
// lightweight head-to-head against the qemu-wasm riscv64 target: ~100 KB engine
// vs ~11 MB, sub-second boot vs several seconds.

import type { Profile } from "./backend-types.ts";

/** The TinyEMU backend-private boot config (see tinyemu.ts). */
export interface TinyEmuConfig {
  /** guest RAM in MB */
  ramMB: number;
  /** kernel command line */
  cmdline: string;
  /** enable the virtio NIC, bridged onto pc's sdk/system/vnet/internal LAN (the guest gets a
   *  DHCP lease from the gateway — see the rootfs init) */
  net?: boolean;
  /** enable the native virtio-9p pc-VFS device (#658): mount tag "yorevfs",
   *  raw 9P frames bridged straight to pc's shared 9P server — the guest
   *  mounts /mnt/yore with trans=virtio, no network in the path */
  pcVfs9p?: boolean;
}

export const TINYEMU_PROFILES: Profile[] = [
  {
    id: "tinyemu-linux-riscv64",
    name: "Linux (RISC-V 64)",
    description:
      "TinyEMU — riscv64 busybox, text console, network + pc files at /mnt/yore. ~100 KB engine, sub-second boot.",
    icon: "px-linux",
    config: {
      ramMB: 256,
      cmdline: "console=hvc0 root=/dev/vda rw",
      net: true,
      pcVfs9p: true,
    } satisfies TinyEmuConfig,
  },
];
