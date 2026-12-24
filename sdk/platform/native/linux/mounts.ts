// The folders other volumes are mounted at, as the kernel lists them.
import { readFileSync } from "node:fs";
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

/** What a `/proc/self/mounts` lists: where, and what kind of files. */
const listed = (mounts: string) =>
  mounts.split("\n").flatMap((line) => {
    const [, top, type] = line.split(" ");
    if (!top || !type) return [];
    // (A space, a tab, a line's end and a backslash are written in octal.)
    const path = top.replace(/\\([0-7]{3})/g, (_, octal: string) =>
      String.fromCharCode(parseInt(octal, 8)),
    );
    return [{ path, type }];
  });

/** The mounted folders of a `/proc/self/mounts`, each once. */
export function volumesOf(mounts: string): string[] {
  return [
    ...new Set(listed(mounts).flatMap(({ path, type }) => (NO_VOLUMES.has(type) ? [] : [path]))),
  ];
}

/** Files that come over a network. */
const NETWORK = /^(?:nfs4?|cifs|smb3|smbfs|afs|ceph|9p|davfs|glusterfs|ncpfs)$/;
/** Of what programs mount, all but these may: views of files that are here. */
const LOCAL = new Set(
  ["bindfs", "cryfs", "encfs", "gocryptfs", "mergerfs", "portal", "snapfuse", "squashfuse"].map(
    (name) => `fuse.${name}`,
  ),
);

/** What the real `path` is on. */
function mountAt(path: string, mounts: string) {
  let at = { path: "", type: "" };
  for (const mount of listed(mounts)) {
    const isAround = mount.path === "/" || path === mount.path || path.startsWith(`${mount.path}/`);
    // Of two at one place the later is what is seen.
    if (isAround && mount.path.length >= at.path.length) at = mount;
  }
  return at;
}

/** Whether what is at the real `path` comes over a network, by a
 *  `/proc/self/mounts`: the files of another computer, which writes to them too. */
export function isRemote(path: string, mounts: string): boolean {
  const { type } = mountAt(path, mounts);
  return NETWORK.test(type) || (/^fuse(?:\.|$)/.test(type) && !LOCAL.has(type));
}

/** The same by what is mounted now, and not for what is on one disk with the
 *  folder `home`: that is the user's own, wherever it is. */
export function isRemotePath(path: string, home: string): boolean {
  const mounts = readFileSync("/proc/self/mounts", "utf8");
  return mountAt(path, mounts).path !== mountAt(home, mounts).path && isRemote(path, mounts);
}

export async function mountedVolumes(): Promise<string[]> {
  return volumesOf(await readFile("/proc/self/mounts", "utf8"));
}
