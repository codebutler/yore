// v86-catalog.js — pure data: the v86 backend's gallery profiles. OS images
// are fetched at boot from the v86 author's image repo (copy/images) via
// raw.githubusercontent.com — COEP-safe (ACAO:* + CORP:cross-origin). This
// is the documented remote-content exception, modeled on js/apps/wasm4/.
// `config` is consumed only by v86.js.
/** @typedef {import("./backend-types.js").Profile} Profile */

const MIRROR = "https://raw.githubusercontent.com/copy/images/master/";

/** @type {Profile[]} */
export const V86_PROFILES = [
  {
    id: "freedos",
    name: "FreeDOS",
    description: "FreeDOS on a 720K boot floppy — a C:\\> prompt.",
    icon: "px-dosbox",
    config: {
      memory_size: 32 * 1024 * 1024,
      vga_memory_size: 2 * 1024 * 1024,
      boot: "fda",
      image: { kind: "fda", url: MIRROR + "freedos722.img" },
    },
  },
  {
    id: "kolibri",
    name: "KolibriOS",
    description: "KolibriOS — a tiny assembly-written GUI OS on a 1.44M floppy.",
    icon: "px-monitor",
    config: {
      memory_size: 64 * 1024 * 1024,
      vga_memory_size: 8 * 1024 * 1024,
      boot: "fda",
      image: { kind: "fda", url: MIRROR + "kolibri.img" },
    },
  },
  {
    id: "linux",
    name: "Linux",
    description: "A small Linux live CD (boots to a shell).",
    icon: "px-linux",
    config: {
      memory_size: 128 * 1024 * 1024,
      vga_memory_size: 8 * 1024 * 1024,
      boot: "cdrom",
      image: { kind: "cdrom", url: MIRROR + "linux.iso" },
    },
  },
  {
    id: "openbsd",
    name: "OpenBSD",
    description: "OpenBSD on a 1.44M boot floppy.",
    icon: "px-monitor",
    config: {
      memory_size: 64 * 1024 * 1024,
      vga_memory_size: 8 * 1024 * 1024,
      boot: "fda",
      image: { kind: "fda", url: MIRROR + "openbsd.img" },
    },
  },
];

export default V86_PROFILES;
