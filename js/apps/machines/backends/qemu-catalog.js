// qemu-catalog.js — gallery profiles for the QEMU (wasm) backend. `config` is
// BACKEND-PRIVATE (consumed only by qemu.js): it names the disc package that
// carries the engine + guest assets, the file lists, and the QEMU argv.
//
// Unlike v86's streamed remote images, everything a qemu profile boots ships
// on its disc package (.claude/rules/disc-packages.md) — offline after
// install. The engine (qemu-system-x86_64.{js,wasm,worker.js}) and the boot
// assets live on the SAME disc, so one ensureDisc() covers both.
/** @typedef {import("./backend-types.js").Profile} Profile */

const MB = 1024 * 1024;

// Everything the backend reads off the "QEMU x86_64" disc — the single
// source of truth for the disc layout. scripts/build-qemu-x86_64-disc.mjs
// packages exactly this list; the profiles below reference subsets of it
// (enforced by qemu-catalog.test.js).
export const QEMU_DISC_FILES = [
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
      pkgId: "qemu-x86_64",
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
