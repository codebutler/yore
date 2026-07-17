// qemu-catalog.js — gallery profiles for the QEMU (wasm) backend. `config` is
// BACKEND-PRIVATE (consumed only by qemu.js): the vendored file lists, the
// QEMU argv, and (for the derived x86 profiles) the boot medium to fetch.
//
// Two profile kinds:
//   - The native 64-bit profile: engine + BIOS + guest all vendored under
//     vendor/qemu/, loaded lazily by URL on first boot.
//   - DERIVED classic-x86 profiles (deriveQemuX86Profiles): the subset of the
//     v86 gallery whose boot medium is one plain downloadable disk image
//     (fda/hda/cdrom) small enough to fetch whole into the engine's MEMFS.
//     These carry the SAME profile id as their v86 twin, which is what makes
//     the New VM gallery group them into one tile and offer the engine picker
//     (index.ts's confirm flow). `media` names the image; qemu.js fetches it
//     at boot (progress → the BootProgress seam) and boots it with the
//     matching -fda/-hda/-cdrom argv.
// Data-only import (the v86 PROFILE LIST, not the v86 engine module) — the
// "no backend-to-backend imports" rule guards engine modules; this leaf
// catalog is the shared source the derived profiles are computed from.
import { V86_PROFILES } from "./v86-catalog.ts";
import type { Profile } from "./backend-types.ts";

const MB = 1024 * 1024;

// The subset of a v86 catalog entry's config this derivation reads. Mirrors
// v86.ts's own V86Config narrowing (Profile.config is backend-private per
// backend-types.ts — each backend that reads another's catalog shape narrows
// it locally at the point of use).
interface V86MediaImage {
  url: string;
  size: number;
  async?: boolean;
  use_parts?: boolean;
  fixed_chunk_size?: number;
}
type V86MediaKind = "fda" | "hda" | "cdrom";
interface V86SourceConfig {
  state?: unknown;
  initial_state?: unknown;
  filesystem?: unknown;
  bzimage?: unknown;
  multiboot?: unknown;
  memory_size?: number;
  fda?: V86MediaImage;
  hda?: V86MediaImage;
  cdrom?: V86MediaImage;
}

// Whole images are fetched into MEMFS (no streaming/chunked reads like v86's
// async mode), so cap what a derived profile may pull.
const MAX_MEDIA_BYTES = 256 * MB;

// wasm-chardev ring slot allocation (the vendored patch has WASM_CHR_SLOTS=4;
// chardev/char-wasm.c). Slot 0 is the qemu-guest-agent channel (the native
// Linux profile's `-chardev wasm,id=ga0,slot=0`); the TOP slot carries the
// human monitor, always attached (qemu.js appends the -chardev/-monitor pair
// on every boot — the Debug Console). 1–2 stay free for future guest serial
// consoles.
export const MONITOR_CHR_SLOT = 3;

// Shared argv tail for every profile (the display/input/monitor shape).
const BASE_ARGS = [
  "-M",
  "pc",
  "-accel",
  "tcg,tb-size=500",
  "-L",
  "/pack/",
  "-nic",
  "none",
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
];

const ENGINE_FILES = [
  "qemu-system-x86_64.js",
  "qemu-system-x86_64.wasm",
  "qemu-system-x86_64.worker.js",
];

const BIOS_FILES = ["bios-256k.bin", "vgabios-stdvga.bin", "kvmvapic.bin", "linuxboot_dma.bin"];

// The media kind → boot argv mapping (media.img is where qemu.js's worker
// materializes the image in MEMFS). format=raw is explicit — QEMU warns
// and write-restricts block 0 when it has to probe a raw image.
const MEDIA_ARGS: Record<string, string[]> = {
  fda: ["-drive", "file=/pack/media.img,format=raw,if=floppy", "-boot", "a"],
  hda: ["-drive", "file=/pack/media.img,format=raw,if=ide,media=disk", "-boot", "c"],
  cdrom: ["-drive", "file=/pack/media.img,format=raw,if=ide,media=cdrom", "-boot", "d"],
};

// Lazy (part-streamed) variants: the MEMFS file is a read-only lazy view
// fetching 256KB–1MB parts on demand (qemu-worker's createLazyPartsFile), so
// a writable disk needs snapshot=on — QEMU's automatic temporary qcow2 COW
// overlay (writes land in /tmp in MEMFS, base stays read-only). A cdrom is
// read-only by nature; no overlay.
const LAZY_MEDIA_ARGS: Record<string, string[]> = {
  hda: ["-drive", "file=/pack/media.img,format=raw,if=ide,media=disk,snapshot=on", "-boot", "c"],
  cdrom: ["-drive", "file=/pack/media.img,format=raw,if=ide,media=cdrom", "-boot", "d"],
};

/**
 * Derive QEMU-bootable variants of v86 gallery profiles: entries whose boot
 * medium is exactly ONE image (fda/hda/cdrom) with a direct url+size — no
 * v86 save-state boots (`state`/`initial_state`), no 9p-root (`filesystem`).
 * Two media shapes qualify:
 *   - plain whole-fetch images up to MAX_MEDIA_BYTES (fetched into MEMFS),
 *   - part-streamed images (`async` + `use_parts` + `fixed_chunk_size`, the
 *     uniform copy.sh scheme, any size): materialized as a LAZY read-only
 *     MEMFS file fetching parts on demand (`media.lazy`), with writes going
 *     to a temporary qcow2 overlay (snapshot=on) — the whole reason big
 *     guests like Windows 2000 can boot under qemu at all.
 * The derived profile keeps the source's id/name/icon so the gallery can
 * group the two into one tile.
 * @param {Profile[]} v86Profiles
 * @returns {Profile[]}
 */
export function deriveQemuX86Profiles(v86Profiles: Profile[]): Profile[] {
  /** @type {Profile[]} */
  const out: Profile[] = [];
  for (const p of v86Profiles) {
    const c = p.config as V86SourceConfig;
    if (c.state || c.initial_state || c.filesystem || c.bzimage || c.multiboot) continue;
    const kinds = (["fda", "hda", "cdrom"] as const).filter((k) => c[k]);
    if (kinds.length !== 1) continue;
    const kind: V86MediaKind = kinds[0];
    const media = c[kind];
    if (!media?.url || !media.size) continue;
    // Part-streamed (lazy) vs whole-fetch. zstd-compressed parts would need
    // a decompressor in the worker — skip those.
    const lazy = !!(media.async && media.use_parts && media.fixed_chunk_size);
    if (lazy && (media.url.endsWith(".zst") || !LAZY_MEDIA_ARGS[kind])) continue;
    if (!lazy) {
      if (media.size > MAX_MEDIA_BYTES) continue;
      if (media.async || media.use_parts || media.fixed_chunk_size) continue;
    }
    // Some catalog urls are protocol-relative; pin them to https so the
    // worker's fetch doesn't inherit an http dev-server scheme.
    const url = media.url.startsWith("//") ? `https:${media.url}` : media.url;
    out.push({
      id: p.id,
      name: p.name,
      description: p.description,
      icon: p.icon,
      config: {
        engineJs: "qemu-system-x86_64.js",
        engineFiles: ENGINE_FILES,
        pack: BIOS_FILES,
        // QEMU's own overhead wants a floor beyond v86's often-tiny sizes.
        memoryBytes: Math.max(c.memory_size ?? 64 * MB, 128 * MB),
        media: lazy
          ? { kind, url, size: media.size, lazy: true, chunkSize: media.fixed_chunk_size }
          : { kind, url, size: media.size },
        args: [...(lazy ? LAZY_MEDIA_ARGS : MEDIA_ARGS)[kind], ...BASE_ARGS],
      },
    });
  }
  return out;
}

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
const NATIVE_PROFILES: Profile[] = [
  {
    id: "qemu-linux-x86_64",
    name: "Linux (x86_64)",
    description: "64-bit Linux — busybox userland, VGA console",
    icon: "px-linux",
    config: {
      engineJs: "qemu-system-x86_64.js",
      engineFiles: ENGINE_FILES,
      // Files copied into the engine's MEMFS at /pack/ (BIOS roms + guest).
      pack: [...BIOS_FILES, "bzImage", "rootfs.bin"],
      memoryBytes: 512 * MB,
      // virtio-net bridged onto the js/vnet LAN (the backend appends the
      // -netdev wasm + -device pair per boot, with a unique MAC). The guest
      // rcS runs udhcpc automatically. `-nic none` in BASE_ARGS only
      // suppresses QEMU's DEFAULT NIC — the explicit device still attaches.
      net: true,
      // Standard qemu-guest-agent over virtio-serial (#436): chardev slot 0
      // ↔ org.qemu.guest_agent.0. The guest image ships stock qemu-ga,
      // started by rcS; the host probes it for clean Power Off.
      guestAgent: true,
      // Bidirectional clipboard via the stock qemu-vdagent chardev ↔ the
      // guest's spice-vdagent (com.redhat.spice.0). The vendored ui/wasm.c
      // registers a clipboard peer bridging the hub to the browser clipboard.
      clipboard: true,
      // argv sans -m (derived from memoryBytes) and -incoming (derived from
      // savedState). -display wasm is the vendored canvas display backend.
      args: [
        "-drive",
        "if=virtio,format=raw,file=/pack/rootfs.bin",
        "-kernel",
        "/pack/bzImage",
        "-append",
        "root=/dev/vda rootwait rw",
        "-device",
        "virtio-serial-pci",
        "-chardev",
        "wasm,id=ga0,slot=0",
        "-device",
        "virtserialport,chardev=ga0,name=org.qemu.guest_agent.0",
        // Clipboard: the stock qemu-vdagent chardev on com.redhat.spice.0.
        "-chardev",
        "qemu-vdagent,id=vdagent,name=vdagent,clipboard=on",
        "-device",
        "virtserialport,chardev=vdagent,name=com.redhat.spice.0",
        ...BASE_ARGS,
      ],
    },
  },
];

/** The full qemu gallery: the native 64-bit profile + every derived classic
 *  x86 profile (same ids as their v86 twins — the gallery groups them).
 *  @type {Profile[]} */
export const QEMU_PROFILES: Profile[] = [
  ...NATIVE_PROFILES,
  ...deriveQemuX86Profiles(V86_PROFILES),
];
