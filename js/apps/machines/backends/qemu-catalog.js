// qemu-catalog.js — gallery profiles for the QEMU (wasm) backend. `config` is
// BACKEND-PRIVATE (consumed only by qemu.js): the vendored file lists and the
// QEMU argv.
//
// Unlike v86's streamed remote images, everything a qemu profile boots is
// vendored under vendor/qemu/ (engine + BIOS roms + guest image) and loads
// lazily by URL on first boot — offline-capable like the rest of pc.
/** @typedef {import("./backend-types.js").Profile} Profile */

const MB = 1024 * 1024;

// Everything the backend loads from vendor/qemu/ — the single source of
// truth for the vendored-asset layout (vendor/qemu/build.sh regenerates
// exactly these files). The profiles below reference subsets of it
// (enforced by qemu-catalog.test.js).
export const QEMU_VENDOR_FILES = [
  "qemu-system-x86_64.js",
  "qemu-system-x86_64.wasm",
  "qemu-system-x86_64.worker.js",
  "bios-256k.bin",
  "vgabios-stdvga.bin",
  "kvmvapic.bin",
  "linuxboot_dma.bin",
  "bzImage",
  "rootfs.bin",
];

/** @type {Profile[]} */
export const QEMU_PROFILES = [
  {
    id: "qemu-linux-x86_64",
    name: "Linux (x86_64)",
    description: "64-bit Linux — busybox userland, VGA console",
    icon: "px-linux",
    config: {
      engineJs: "qemu-system-x86_64.js",
      engineFiles: [
        "qemu-system-x86_64.js",
        "qemu-system-x86_64.wasm",
        "qemu-system-x86_64.worker.js",
      ],
      // Files copied into the engine's MEMFS at /pack/ (BIOS roms + guest).
      pack: [
        "bios-256k.bin",
        "vgabios-stdvga.bin",
        "kvmvapic.bin",
        "linuxboot_dma.bin",
        "bzImage",
        "rootfs.bin",
      ],
      memoryBytes: 512 * MB,
      // argv sans -m (derived from memoryBytes) and -incoming (derived from
      // savedState). -display wasm is the vendored canvas display backend.
      args: [
        "-M",
        "pc",
        "-accel",
        "tcg,tb-size=500",
        "-L",
        "/pack/",
        "-nic",
        "none",
        "-drive",
        "if=virtio,format=raw,file=/pack/rootfs.bin",
        "-kernel",
        "/pack/bzImage",
        "-append",
        "root=/dev/vda rootwait rw",
        "-vga",
        "std",
        "-display",
        "wasm",
        "-monitor",
        "none",
        "-serial",
        "null",
        "-parallel",
        "none",
      ],
    },
  },
];
