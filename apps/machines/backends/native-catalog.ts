// What the computer's own QEMU can run of the gallery. The disk images are the
// ones v86's catalog names; its settings are not used: they are that
// emulator's. `config` is this backend's own (native.ts), but for the names
// `memory_size`, `fda`, `hda`, `cdrom` and `bzimage`, which the details pane
// reads.
import { imageName, pinHttps } from "../image-store.ts";
import type { ImageAsset, Profile } from "./backend-types.ts";
import { V86_PROFILES } from "./v86-catalog.ts";

const MB = 1024 * 1024;

const MEDIA = ["fda", "hda", "cdrom"] as const;

export interface NativeConfig extends Record<string, unknown> {
  readonly processor: "x86_64" | "aarch64" | "riscv64";
  readonly age: "modern" | "old" | "emulated";
  /** In bytes. */
  readonly memory_size: number;
  readonly fda?: ImageAsset;
  readonly hda?: ImageAsset;
  readonly cdrom?: ImageAsset;
  readonly bzimage?: ImageAsset;
  readonly initrd?: ImageAsset;
  readonly commandLine?: string;
  /** Files that came with Yore, by their address. */
  readonly shipped?: { readonly disk: string; readonly kernel: string };
  readonly localTime: boolean;
  readonly card: "virtio" | "pcnet" | null;
  readonly tablet: boolean;
  readonly helpers: boolean;
}

export type NativeProfile = Omit<Profile, "config"> & { config: NativeConfig };

/** These have a driver for this card, and for none newer. */
const PCNET = new Set([
  "windows95",
  "windows98-boot",
  "windows-me",
  "windows2000-boot",
  "windowsxp",
]);
/** They fail on a processor as fast as today's. */
const TOO_FAST = new Set(["windows95", "windows98-boot", "windows-me"]);
/** This one's disk was made on a computer without USB: it finds the tablet at
 *  each start and never gets it to work. */
const NO_TABLET = new Set(["windowsxp"]);
const LOCAL_TIME = /windows|dos/i;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;

/** A file of v86's catalog, or null for one QEMU cannot read as it comes. */
function asset(value: unknown, name: string): ImageAsset | null {
  if (!isRecord(value) || typeof value["url"] !== "string") return null;
  const { size, use_parts: parts, fixed_chunk_size: chunk } = value;
  if (typeof size !== "number" || value["url"].endsWith(".zst")) return null;
  const url = pinHttps(value["url"]);
  // An image in parts has no name of its own (`…/winxp/.img`).
  return parts && typeof chunk === "number"
    ? { url, size, chunkSize: chunk, name }
    : { url, size, chunkSize: size, whole: true, name: imageName(url) };
}

/** The profile of v86's for QEMU, or null when it cannot start it: one whose
 *  files only v86 can serve, or are packed as only it unpacks them. */
export function nativeProfile(profile: Profile): NativeProfile | null {
  const { id, name, description, icon, config: c } = profile;
  if (c["filesystem"]) return null;
  const kernel = c["bzimage"] ?? c["multiboot"];
  const kinds = MEDIA.filter((kind) => c[kind]);
  const media = Object.fromEntries(
    kinds.flatMap((kind) => {
      const file = asset(c[kind], name);
      return file ? [[kind, file]] : [];
    }),
  );
  const [bzimage, initrd] = [asset(kernel, name), asset(c["initrd"], name)];
  if (Object.keys(media).length !== kinds.length || kinds.length + (kernel ? 1 : 0) !== 1)
    return null;
  if ((kernel && !bzimage) || (c["initrd"] && !initrd)) return null;
  const memory = typeof c["memory_size"] === "number" ? c["memory_size"] : 64 * MB;
  return {
    id,
    name,
    description,
    icon,
    config: {
      processor: "x86_64",
      age: TOO_FAST.has(id) ? "emulated" : "old",
      memory_size: memory,
      ...media,
      ...(bzimage ? { bzimage } : {}),
      ...(initrd ? { initrd } : {}),
      ...(typeof c["cmdline"] === "string" ? { commandLine: c["cmdline"] } : {}),
      localTime: LOCAL_TIME.test(name),
      card: PCNET.has(id) ? "pcnet" : kernel ? "virtio" : null,
      tablet: !NO_TABLET.has(id),
      helpers: false,
    },
  };
}

const LINUX = {
  age: "modern",
  memory_size: 512 * MB,
  localTime: false,
  card: "virtio",
  helpers: false,
} as const;

/** The small Linux systems that come with Yore, one for each processor. */
const SHIPPED: readonly NativeProfile[] = [
  {
    id: "qemu-linux-x86_64",
    name: "Linux (x86_64)",
    description: "64-bit Linux — busybox userland, VGA console",
    icon: "px-linux",
    config: {
      ...LINUX,
      processor: "x86_64",
      shipped: {
        disk: new URL("../../../vendor/qemu/rootfs.bin", import.meta.url).href,
        kernel: new URL("../../../vendor/qemu/bzImage", import.meta.url).href,
      },
      commandLine: "root=/dev/vda rootwait rw",
      tablet: true,
      helpers: true,
    },
  },
  {
    id: "qemu-linux-aarch64",
    name: "Linux (aarch64)",
    description: "64-bit ARM Linux — busybox userland, virtio-gpu console",
    icon: "px-linux",
    config: {
      ...LINUX,
      processor: "aarch64",
      shipped: {
        disk: new URL("../../../vendor/qemu/rootfs-aarch64.bin", import.meta.url).href,
        kernel: new URL("../../../vendor/qemu/Image-aarch64.gz", import.meta.url).href,
      },
      commandLine: "root=/dev/vda rootwait rw console=tty0",
      // A text console: its pointer was only ever tried as a mouse.
      tablet: false,
    },
  },
  {
    id: "qemu-linux-riscv64",
    name: "Linux (riscv64)",
    description: "64-bit RISC-V Linux — busybox userland, virtio-gpu console",
    icon: "px-linux",
    config: {
      ...LINUX,
      processor: "riscv64",
      shipped: {
        disk: new URL("../../../vendor/qemu/rootfs-riscv64.bin", import.meta.url).href,
        kernel: new URL("../../../vendor/qemu/Image-riscv64", import.meta.url).href,
      },
      commandLine: "root=/dev/vda rootwait rw console=tty0",
      tablet: false,
    },
  },
];

export const NATIVE_PROFILES: readonly NativeProfile[] = [
  ...SHIPPED,
  ...V86_PROFILES.flatMap((profile) => nativeProfile(profile) ?? []),
];

/** All that has to be here before the machine starts. */
export const nativeAssets = (config: NativeConfig): ImageAsset[] =>
  [config.fda, config.hda, config.cdrom, config.bzimage, config.initrd].filter(
    (each) => each !== undefined,
  );
