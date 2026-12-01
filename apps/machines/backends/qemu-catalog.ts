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

interface QemuCatalogConfig extends Record<string, unknown> {
  engineFiles: string[];
  pack: string[];
  engineJs: string;
  args: string[];
  memoryBytes: number;
  media?: {
    kind: V86MediaKind;
    url: string;
    size: number;
    lazy?: boolean;
    chunkSize?: number;
  };
  net?: boolean;
  nicModel?: string;
  guestAgent?: boolean;
  clipboard?: boolean;
  ctlVsock?: boolean;
  audio?: boolean;
  absPointer?: boolean;
  opticalDrive?: boolean;
}
type QemuCatalogProfile = Omit<Profile, "config"> & { config: QemuCatalogConfig };
type DerivedQemuProfile = QemuCatalogProfile & {
  config: QemuCatalogConfig & { media: NonNullable<QemuCatalogConfig["media"]> };
};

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

// Shared argv pieces for every x86 profile (the display/input/monitor shape).
const BASE_ARGS_HEAD = [
  "-M",
  // pcspk-audiodev routes the emulated PC speaker (PIT ch2 → port 61h) to the
  // `snd` wasm audiodev (defined in BASE_ARGS_TAIL), so DOS beeps / the console
  // bell play with no guest sound driver at all — alongside the AC97 card that
  // modern guests use for real audio. Both feed the one wasm PCM ring.
  "pc,pcspk-audiodev=snd",
  "-accel",
  "tcg,tb-size=500",
  "-L",
  "/pack/",
  "-nic",
  "none",
  "-vga",
  "std",
];
// Absolute pointing device: a USB tablet (needs the UHCI controller that
// `-usb` adds). The guest cursor then tracks the host cursor 1:1 with no
// pointer-lock capture — the relative PS/2 mouse (still present as the -M pc
// default, harmlessly ignored for GUI input) never moved GUI guests
// reliably. Win2K and every modern x86 guest ship USB-HID drivers. Profiles
// built on BASE_ARGS set config.absPointer so qemu.ts uses the absolute
// input path (WASM_INPUT_MOUSE_ABS); the -M virt arch guests (VIRT_TAIL)
// don't, and keep the relative pointer-lock path.
const USB_TABLET_ARGS = ["-usb", "-device", "usb-tablet"];
// Guest sound (#727): the `wasm` audiodev (audio/wasm.c — a lock-free PCM ring
// to the embedder) fixed to s16 stereo 48 kHz so the JS side needs no format
// negotiation, driven by an AC97 card. AC97 has the broadest in-box driver
// coverage across the gallery (Win2K/XP built-in Intel 82801, Win98's AC97
// driver, Linux snd-intel8x0) and is a light PCI device under TCG. The mixer
// resamples the guest's native rate to the fixed backend format.
const AUDIO_ARGS = [
  "-audiodev",
  "wasm,id=snd,out.frequency=48000,out.channels=2,out.format=s16",
  "-device",
  "AC97,audiodev=snd",
];
const BASE_ARGS_TAIL = [
  "-display",
  "wasm",
  "-monitor",
  "none",
  "-serial",
  "null",
  "-parallel",
  "none",
  ...AUDIO_ARGS,
];
const BASE_ARGS = [...BASE_ARGS_HEAD, ...USB_TABLET_ARGS, ...BASE_ARGS_TAIL];

// Guests whose image cannot drive the USB tablet, kept on the relative
// PS/2 pointer-lock path instead (`absPointer:false`, no `-usb -device
// usb-tablet`). The gallery's Windows XP image was prepared under v86 —
// which emulates NO USB controller — so its XP install can't complete USB
// enumeration here: every boot pops "Found New Hardware: Universal Serial
// Bus (USB) Controller" (re-detected each cold boot without a disk overlay)
// and the tablet never binds, leaving
// the absolute input path with no consumer — a completely dead mouse. Its
// PS/2 IntelliMouse works (verified by driving v86's bus directly and via
// the pointer-lock path under qemu), so relative capture is the reliable
// seam for this guest. Keyed by derived-profile id.
const RELATIVE_POINTER_GUESTS = new Set(["windowsxp"]);

const ENGINE_FILES = [
  "qemu-system-x86_64.js",
  "qemu-system-x86_64.wasm",
  "qemu-system-x86_64.worker.js",
];

const BIOS_FILES = ["bios-256k.bin", "vgabios-stdvga.bin", "kvmvapic.bin", "linuxboot_dma.bin"];

// The media kind → boot argv mapping (media.img is where qemu.js's worker
// materializes the image in MEMFS). format=raw is explicit — QEMU warns
// and write-restricts block 0 when it has to probe a raw image.
type V86MediaKind = "fda" | "hda" | "cdrom";
const MEDIA_ARGS: Record<V86MediaKind, string[]> = {
  fda: ["-drive", "file=/pack/media.img,format=raw,if=floppy", "-boot", "a"],
  hda: ["-drive", "file=/pack/media.img,format=raw,if=ide,media=disk", "-boot", "c"],
  cdrom: ["-drive", "file=/pack/media.img,format=raw,if=ide,media=cdrom", "-boot", "d"],
};

// Lazy (part-streamed) variants: the MEMFS file is a lazy view fetching
// 256KB–1MB parts on demand (qemu-worker's createLazyPartsFile). HDA is
// writable — dirties are journaled in the worker and flushed to the VM's
// CBHD overlay (autosave / power-off / pagehide; VirtualBox-style; shared
// base stays pristine). No snapshot=on: that temp qcow2 was session-only
// and discarded guest writes.
// A cdrom is read-only by nature.
const LAZY_MEDIA_ARGS: Partial<Record<V86MediaKind, string[]>> = {
  hda: ["-drive", "file=/pack/media.img,format=raw,if=ide,media=disk", "-boot", "c"],
  cdrom: ["-drive", "file=/pack/media.img,format=raw,if=ide,media=cdrom", "-boot", "d"],
};

// An EMPTY auxiliary ATAPI optical drive on the secondary IDE master (ide.1
// unit 0 — the classic PC "D:" CD-ROM), stable qdev id `toolscd`. Disk- and
// CD-booting x86 guests get this so the Machines app's "Insert CD" indicator
// has a live target to hot-swap an upstream tools ISO (virtio-win /
// spice-guest-tools, #641) into while the guest runs — qemu.ts's insertCd
// writes the bytes into MEMFS and drives an HMP `change toolscd …` over the
// monitor. The boot medium (ide.0) is untouched, so this never shifts the
// boot order or the guest's system disk. Floppy-only guests (DOS) skip it —
// no ATAPI, nothing to install from a driver CD. `-drive if=none` (a bare
// block backend, no media) + an explicit `-device ide-cd` is the
// version-stable way to name the drive so the monitor command can address it.
const TOOLS_CD_ARGS = [
  "-drive",
  "if=none,id=toolscd",
  "-device",
  "ide-cd,drive=toolscd,bus=ide.1,unit=0",
];

// Legacy Windows guests can't drive virtio-net, but Windows 9x/2000 ship an
// in-box AMD PCnet driver (PCI\VEN_1022&DEV_2000 → "AMD PCNET Family Ethernet
// Adapter") — the same reason VirtualBox/VMware default old-Windows guests to
// PCnet. So their derived profiles present `pcnet` instead of virtio-net-pci
// and enable the vnet bridge; a virtio NIC would just show as an undriven
// "unknown PCI device". Keyed by the v86/derived profile id. NT4 and older are
// intentionally omitted — their in-box NIC set differs (DEC 21140 / NE2000) and
// wants per-guest verification before enabling. Modern guests keep the default
// virtio-net-pci (they have paravirt drivers).
const LEGACY_WINDOWS_NIC: Record<string, string> = {
  windows95: "pcnet",
  "windows98-boot": "pcnet",
  "windows-me": "pcnet",
  "windows2000-boot": "pcnet",
  windowsxp: "pcnet",
};

/**
 * Derive QEMU-bootable variants of v86 gallery profiles: entries whose boot
 * medium is exactly ONE image (fda/hda/cdrom) with a direct url+size — no
 * v86 save-state boots (`state`/`initial_state`), no 9p-root (`filesystem`).
 * Two media shapes qualify:
 *   - plain whole-fetch images up to MAX_MEDIA_BYTES (fetched into MEMFS),
 *   - part-streamed images (`async` + `use_parts` + `fixed_chunk_size`, the
 *     uniform copy.sh scheme, any size): materialized as a LAZY MEMFS file
 *     fetching parts on demand (`media.lazy`); HDA writes are journaled and
 *     persisted as a per-VM CBHD overlay — the whole reason big guests like
 *     Windows 2000 can boot under qemu at all.
 * The derived profile keeps the source's id/name/icon so the gallery can
 * group the two into one tile.
 * @param {Profile[]} v86Profiles
 * @returns {Profile[]}
 */
export function deriveQemuX86Profiles(v86Profiles: Profile[]): DerivedQemuProfile[] {
  /** @type {Profile[]} */
  const out: DerivedQemuProfile[] = [];
  for (const p of v86Profiles) {
    const c = p.config as V86SourceConfig;
    if (c.state || c.initial_state || c.filesystem || c.bzimage || c.multiboot) continue;
    const kinds = (["fda", "hda", "cdrom"] as const).filter((k) => c[k]);
    if (kinds.length !== 1) continue;
    const kind = kinds[0];
    if (!kind) continue;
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
    // Disk/CD guests get the auxiliary tools optical drive (see TOOLS_CD_ARGS);
    // floppy-only DOS guests don't. `opticalDrive` tells qemu.ts to expose the
    // clickable CD indicator + insertCd/ejectCd for this profile.
    const opticalDrive = kind !== "fda";
    // Old-Windows guests get a NIC they have an in-box driver for (see
    // LEGACY_WINDOWS_NIC); qemu.ts attaches the -netdev wasm vnet bridge + this
    // device model when `net` is set. Other derived guests stay networkless.
    const nicModel = LEGACY_WINDOWS_NIC[p.id];
    // Most GUI guests take the usb-tablet absolute pointer; the
    // RELATIVE_POINTER_GUESTS exceptions boot without USB entirely and use
    // the PS/2 pointer-lock path (see the set's comment).
    const relativePointer = RELATIVE_POINTER_GUESTS.has(p.id);
    const mediaArgs = lazy ? LAZY_MEDIA_ARGS[kind] : MEDIA_ARGS[kind];
    if (!mediaArgs) continue;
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
        args: [
          ...mediaArgs,
          ...(opticalDrive ? TOOLS_CD_ARGS : []),
          ...(relativePointer ? [...BASE_ARGS_HEAD, ...BASE_ARGS_TAIL] : BASE_ARGS),
        ],
        // BASE_ARGS carries `-usb -device usb-tablet` → absolute pointer;
        // the relative-pointer exceptions boot USB-less on pointer lock.
        absPointer: !relativePointer,
        opticalDrive,
        // AC97 sound is in BASE_ARGS_TAIL (both pointer variants), so every x86
        // guest has a card; qemu.ts wires the wasm-audio ring pump when set.
        audio: true,
        ...(nicModel ? { net: true, nicModel } : {}),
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
  // aarch64/riscv64 targets (#640). Vendored alongside x86_64 — engine wasm
  // loads lazily by URL on first boot of a profile, so committing these costs
  // repo size only, not base load. Guest files are per-arch (all three arches
  // share this flat dir, so a bare "rootfs.bin"/"Image" would collide).
  "qemu-system-aarch64.js",
  "qemu-system-aarch64.wasm",
  "qemu-system-aarch64.worker.js",
  "Image-aarch64.gz",
  "rootfs-aarch64.bin",
  "qemu-system-riscv64.js",
  "qemu-system-riscv64.wasm",
  "qemu-system-riscv64.worker.js",
  "opensbi-riscv64-generic-fw_dynamic.bin",
  "Image-riscv64",
  "rootfs-riscv64.bin",
];

const AARCH64_ENGINE = [
  "qemu-system-aarch64.js",
  "qemu-system-aarch64.wasm",
  "qemu-system-aarch64.worker.js",
];
const RISCV64_ENGINE = [
  "qemu-system-riscv64.js",
  "qemu-system-riscv64.wasm",
  "qemu-system-riscv64.worker.js",
];

// Shared argv tail for the -M virt arch profiles: virtio-gpu framebuffer
// console (the guest kernels enable fbcon on it), virtio keyboard + RELATIVE
// mouse (the input seam speaks PS/2-style deltas — virtio-tablet would need
// absolute coords), and the same display/monitor shape as BASE_ARGS (which is
// x86-specific: -M pc + -vga std don't exist on virt machines).
const VIRT_TAIL = [
  "-accel",
  "tcg,tb-size=500",
  "-L",
  "/pack/",
  "-nic",
  "none",
  "-device",
  "virtio-gpu-pci",
  "-device",
  "virtio-keyboard-pci",
  "-device",
  "virtio-mouse-pci",
  "-display",
  "wasm",
  "-monitor",
  "none",
  "-serial",
  "null",
  "-parallel",
  "none",
];

/** @type {Profile[]} */
const ARCH_PROFILES: QemuCatalogProfile[] = [
  {
    id: "qemu-linux-aarch64",
    name: "Linux (aarch64)",
    description: "64-bit ARM Linux — busybox userland, virtio-gpu console",
    icon: "px-linux",
    config: {
      engineJs: "qemu-system-aarch64.js",
      engineFiles: AARCH64_ENGINE,
      // -M virt direct-boots -kernel; no firmware. QEMU's arm loader gunzips
      // Image.gz itself, so the pack carries the compressed kernel.
      pack: ["Image-aarch64.gz", "rootfs-aarch64.bin"],
      memoryBytes: 512 * MB,
      net: true,
      args: [
        "-M",
        "virt",
        // virt's default CPU is the 32-bit cortex-a15 — pin a 64-bit core.
        "-cpu",
        "cortex-a53",
        "-drive",
        "if=virtio,format=raw,file=/pack/rootfs-aarch64.bin",
        "-kernel",
        "/pack/Image-aarch64.gz",
        "-append",
        "root=/dev/vda rootwait rw console=tty0",
        ...VIRT_TAIL,
      ],
    },
  },
  {
    id: "qemu-linux-riscv64",
    name: "Linux (riscv64)",
    description: "64-bit RISC-V Linux — busybox userland, virtio-gpu console",
    icon: "px-linux",
    config: {
      engineJs: "qemu-system-riscv64.js",
      engineFiles: RISCV64_ENGINE,
      // -bios default resolves OpenSBI from -L /pack/.
      pack: ["opensbi-riscv64-generic-fw_dynamic.bin", "Image-riscv64", "rootfs-riscv64.bin"],
      memoryBytes: 512 * MB,
      net: true,
      args: [
        "-M",
        "virt",
        "-drive",
        "if=virtio,format=raw,file=/pack/rootfs-riscv64.bin",
        "-kernel",
        "/pack/Image-riscv64",
        "-append",
        "root=/dev/vda rootwait rw console=tty0",
        ...VIRT_TAIL,
      ],
    },
  },
];

/** @type {Profile[]} */
const NATIVE_PROFILES: QemuCatalogProfile[] = [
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
      // virtio-net bridged onto the sdk/system/vnet/internal LAN (the backend appends the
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
      // #644: `/Ctl` over virtio-vsock — a host↔guest desktop-control socket
      // independent of the NIC/TCP path. The guest runs `pcctl open calc` /
      // `notify` / `clipget` / `clipset` against the host's vsock /Ctl listener
      // (VMADDR_CID_HOST:1024). Live: the vendored engine carries the
      // virtio-vsock-wasm device and the guest kernel has CONFIG_VIRTIO_VSOCKETS
      // + the pcctl client (see vendor/qemu/SOURCE.md).
      ctlVsock: true,
      // argv sans -m (derived from memoryBytes) and -incoming (derived from
      // savedState). -display wasm is the vendored canvas display backend.
      args: [
        // Let the bundled Linux kernel seed its random pool at boot. Without
        // RDRAND an early snapshot can resume with getrandom() still blocked.
        "-cpu",
        "qemu64,+rdrand",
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
      // BASE_ARGS carries `-usb -device usb-tablet` → absolute pointer.
      absPointer: true,
      // AC97 + PC speaker via the wasm audiodev are in BASE_ARGS_TAIL; the flag
      // starts the host-side PCM pump + bridge (#727).
      audio: true,
    },
  },
];

/** The full qemu gallery: the native 64-bit profile + every derived classic
 *  x86 profile (same ids as their v86 twins — the gallery groups them).
 *  @type {Profile[]} */
export const QEMU_PROFILES: QemuCatalogProfile[] = [
  ...NATIVE_PROFILES,
  ...ARCH_PROFILES,
  ...deriveQemuX86Profiles(V86_PROFILES),
];
