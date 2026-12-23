// Whether a file is on a volume that Yore keeps nothing of beside it: another
// than the home's own that is encrypted, that can be taken away, or of which
// neither can be told (a server's, one a program gives). A folder encrypted on
// its own (fscrypt) counts as such a volume.

import { closeSync, existsSync, openSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
// @ts-expect-error -- bun:ffi is provided only by the pinned native runtime.
import * as runtimeFFI from "bun:ffi";

export interface Mount {
  readonly top: string;
  /** The device it is of, or what stands for one. */
  readonly source: string;
}

/** The mounted folders of a `/proc/self/mounts`. A later one covers an
 *  earlier one at the same folder. */
export function mountsOf(text: string): Mount[] {
  const plain = (word: string) =>
    word.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)));
  return text.split("\n").flatMap((line) => {
    const [source, top] = line.split(" ");
    return source && top ? [{ source: plain(source), top: plain(top) }] : [];
  });
}

/** The mount the path is on. */
export function mountAt(mounts: readonly Mount[], path: string): Mount | null {
  let found: Mount | null = null;
  for (const mount of mounts) {
    const inside = path === mount.top || path.startsWith(mount.top === "/" ? "/" : `${mount.top}/`);
    if (inside && mount.top.length >= (found?.top.length ?? 0)) found = mount;
  }
  return found;
}

/** What the kernel says of its block devices. */
export interface BlockDevices {
  /** The device's folder under /sys/devices, or null. */
  folder(name: string): string | null;
  read(file: string): string | null;
  list(folder: string): readonly string[];
}

const kernel: BlockDevices = {
  folder(name) {
    try {
      return realpathSync(join("/sys/class/block", name));
    } catch {
      return null;
    }
  },
  read(file) {
    try {
      return readFileSync(file, "utf8").trim();
    } catch {
      return null;
    }
  },
  list(folder) {
    try {
      return readdirSync(folder);
    } catch {
      return [];
    }
  },
};

/** What makes a device of others and encrypts nothing: LVM, RAID and
 *  multipath, and the partitions on those. */
const PLAIN_MAPPING = /^(part\d+-)?(LVM|DMRAID|mpath)-/;

/** Whether the block device, or one it is made of, is encrypted or can be
 *  taken away. One the kernel does not know is taken for such. */
export function isForeignDevice(name: string, devices: BlockDevices): boolean {
  const folder = devices.folder(name);
  if (!folder) return true;
  // (cryptsetup says CRYPT, VeraCrypt VERACRYPT or nothing.)
  const mapping = devices.read(join(folder, "dm/uuid"));
  if (mapping === null ? /^dm-\d+$/.test(basename(folder)) : !PLAIN_MAPPING.test(mapping))
    return true;
  // A partition is in its disk's folder, and the disk says it.
  const removable =
    devices.read(join(folder, "removable")) ?? devices.read(join(dirname(folder), "removable"));
  if (removable === "1" || /\/(usb|mmc_host|firewire)\d*\//.test(`${folder}/`)) return true;
  return devices.list(join(folder, "slaves")).some((part) => isForeignDevice(part, devices));
}

/** What the kernel says of folders encrypted on their own (fscrypt: ext4,
 *  f2fs, ubifs). */
export interface FolderKeys {
  /** Whether the item at `path` is in such a folder, or is one. */
  encrypted(path: string): boolean;
  /** Which key the folder is encrypted with, or null when that cannot be
   *  read. */
  keyOf(folder: string): string | null;
}

const STATX_ATTR_ENCRYPTED = 0x800;
/** _IOWR('f', 22, __u8[9]) */
const FS_IOC_GET_ENCRYPTION_POLICY_EX = 0xc0096616;
/** The largest policy there is, `struct fscrypt_policy_v2`. */
const POLICY_BYTES = 24;

function kernelKeys(): FolderKeys {
  const ffi = runtimeFFI as {
    dlopen(
      name: string,
      wanted: Record<string, { args: readonly string[]; returns: string }>,
    ): {
      symbols: {
        statx(at: number, path: Uint8Array, flags: number, mask: number, out: Uint8Array): number;
        ioctl(file: number, request: number, argument: Uint8Array): number;
      };
    };
  };
  const { symbols } = ffi.dlopen("libc.so.6", {
    statx: { args: ["i32", "buffer", "i32", "u32", "buffer"], returns: "i32" },
    ioctl: { args: ["i32", "u64", "buffer"], returns: "i32" },
  });
  return {
    encrypted(path) {
      const out = new Uint8Array(256);
      return (
        symbols.statx(-100, Buffer.from(`${path}\0`), 0, 0, out) === 0 &&
        (new DataView(out.buffer).getUint32(8, true) & STATX_ATTR_ENCRYPTED) !== 0
      );
    },
    keyOf(folder) {
      let file: number;
      try {
        file = openSync(folder, "r");
      } catch {
        return null;
      }
      try {
        // `struct fscrypt_get_policy_ex_arg`: the size, then the policy.
        const out = new Uint8Array(8 + POLICY_BYTES);
        out[0] = POLICY_BYTES;
        if (symbols.ioctl(file, FS_IOC_GET_ENCRYPTION_POLICY_EX, out) !== 0) return null;
        const version = out[8];
        // Its first version names a key in 8 bytes, its second in 16.
        if (version !== 0 && version !== 2) return null;
        const key = version === 0 ? out.subarray(12, 20) : out.subarray(16, 32);
        return `${String(version)}:${Buffer.from(key).toString("hex")}`;
      } finally {
        closeSync(file);
      }
    },
  };
}

const FRESH_MS = 5000;

/** `store`: the folder the versions are kept in. */
export function createForeignVolumes(
  home: string,
  store: string,
  devices: BlockDevices = kernel,
  readMounts: () => string = () => readFileSync("/proc/self/mounts", "utf8"),
  keys: FolderKeys = kernelKeys(),
): (path: string) => boolean {
  // (/home may be a link: to /var/home on some systems.)
  try {
    home = realpathSync(home);
  } catch {
    // It is not there yet.
  }
  /** Whether what is at `path` has a key that its versions would not have. */
  const hasOwnKey = (path: string): boolean => {
    if (!keys.encrypted(path)) return false;
    const key = keys.keyOf(dirname(path));
    if (key === null) return true;
    let folder = store;
    while (folder !== "/" && !existsSync(folder)) folder = dirname(folder);
    return key !== keys.keyOf(folder);
  };
  let mounts: Mount[] = [];
  let known = new Map<string, boolean>();
  let readAt = -Infinity;
  return (path) => {
    if (performance.now() - readAt > FRESH_MS) {
      mounts = mountsOf(readMounts());
      known = new Map();
      readAt = performance.now();
    }
    const source = mountAt(mounts, path)?.source ?? "";
    if (hasOwnKey(path)) return true;
    if (source === mountAt(mounts, home)?.source) return false;
    let foreign = known.get(source);
    if (foreign === undefined) {
      let device: string | null = null;
      try {
        if (source.startsWith("/dev/")) device = basename(realpathSync(source));
      } catch {
        device = basename(source);
      }
      foreign = device === null || isForeignDevice(device, devices);
      known.set(source, foreign);
    }
    return foreign;
  };
}
