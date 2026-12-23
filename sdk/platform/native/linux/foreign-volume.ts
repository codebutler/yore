// Whether a file is on a volume that Yore keeps nothing of beside it: another
// than the home's own that is encrypted, that can be taken away, or of which
// neither can be told (a server's, one a program gives).

import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";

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

/** Whether the block device, or one it is made of, is encrypted or can be
 *  taken away. One the kernel does not know is taken for such. */
export function isForeignDevice(name: string, devices: BlockDevices): boolean {
  const folder = devices.folder(name);
  if (!folder) return true;
  if (devices.read(join(folder, "dm/uuid"))?.startsWith("CRYPT-")) return true;
  // A partition is in its disk's folder, and the disk says it.
  const removable =
    devices.read(join(folder, "removable")) ?? devices.read(join(dirname(folder), "removable"));
  if (removable === "1" || /\/(usb|mmc_host|firewire)\d*\//.test(`${folder}/`)) return true;
  return devices.list(join(folder, "slaves")).some((part) => isForeignDevice(part, devices));
}

const FRESH_MS = 5000;

export function createForeignVolumes(
  home: string,
  devices: BlockDevices = kernel,
  readMounts: () => string = () => readFileSync("/proc/self/mounts", "utf8"),
): (path: string) => boolean {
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
