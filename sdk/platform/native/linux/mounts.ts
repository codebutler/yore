// The folders other volumes are mounted at, as the kernel lists them.
import { readFile } from "node:fs/promises";

/** What holds no files of anyone's: the kernel's own, read-only images, and
 *  the views of files that programs give. An `autofs` mounts something when
 *  it is looked at. */
const NO_VOLUMES = new Set([
  "autofs",
  "binfmt_misc",
  "bpf",
  "cgroup",
  "cgroup2",
  "configfs",
  "debugfs",
  "devpts",
  "devtmpfs",
  "efivarfs",
  "fusectl",
  "hugetlbfs",
  "iso9660",
  "mqueue",
  "nsfs",
  "proc",
  "pstore",
  "rpc_pipefs",
  "securityfs",
  "selinuxfs",
  "squashfs",
  "sysfs",
  "tracefs",
  "fuse.gvfsd-fuse",
  "fuse.portal",
  "fuse.snapfuse",
  // The neighbors' folders, which keep no trash.
  "fuse.yore-neighbors",
]);

/** The mounted folders of a `/proc/self/mounts`, each once. */
export function volumesOf(mounts: string): string[] {
  const tops = mounts.split("\n").flatMap((line) => {
    const [, top, type] = line.split(" ");
    if (!top || !type || NO_VOLUMES.has(type)) return [];
    // (A space, a tab, a line's end and a backslash are written in octal.)
    return [
      top.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8))),
    ];
  });
  return [...new Set(tops)];
}

export async function mountedVolumes(): Promise<string[]> {
  return volumesOf(await readFile("/proc/self/mounts", "utf8"));
}
