// Whether a file is near: on a disk of this computer, not behind a server or
// a program that may never answer. Whoever asks for a file there waits in the
// kernel, and nothing ends that wait. So where another program names a file,
// the desktop first looks at which file system it is on, without asking it.
// Where the user's home is far it counts as near: the desktop waits for it
// everywhere else.
import { lstatSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

/** Another computer's files, and those a program gives (every `fuse.…`; a disk
 *  with a driver of that kind is a `fuseblk`). An `autofs` mounts one when it
 *  is looked at, and `/proc/<pid>/root` leads to what another process has
 *  mounted, of which nothing is said here. */
const FAR = /^(fuse|fuse\..*|nfs\d*|cifs|smb\d*|smbfs|9p|ceph|afs|ncpfs|coda|lustre|autofs|proc)$/;
/** As many links as the kernel follows. */
const MOST_LINKS = 40;

/** What is mounted, as far as this asks. */
export interface Mounts {
  /** Whether what is mounted at a folder is far. */
  readonly far: ReadonlyMap<string, boolean>;
  /** The user's home, with no link in it. */
  readonly home: string;
}

const mountPath = (written: string) =>
  // (A space, a tab, a line's end and a backslash are written in octal.)
  written.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)));

/** Where the mount is that `path` is in. */
function mountOf(path: string, far: ReadonlyMap<string, boolean>): string {
  let at = path;
  while (at !== "/" && !far.has(at)) at = dirname(at);
  return at;
}

/** What a `/proc/self/mountinfo` says; one mounted over another is the later
 *  one. */
export function mountsOf(mountinfo: string, home: string): Mounts {
  const far = new Map<string, boolean>();
  for (const line of mountinfo.split("\n")) {
    const [about, source] = line.split(" - ");
    const top = about?.split(" ")[4];
    const type = source?.split(" ")[0];
    if (top && type) far.set(mountPath(top), FAR.test(type));
  }
  far.set(mountOf(home, far), false);
  return { far, home };
}

/** What is mounted now. Where the system does not say, nothing is far. */
function mountsNow(): Mounts {
  let home = homedir();
  try {
    home = realpathSync(home);
  } catch {
    // There is none.
  }
  try {
    return mountsOf(readFileSync("/proc/self/mountinfo", "utf8"), home);
  } catch {
    return { far: new Map(), home };
  }
}

/** Whether `path`, and all it leads through, is near. A file that is not there
 *  is as near as its folder. */
export function isNear(path: string, { far, home }: Mounts = mountsNow()): boolean {
  if (!isAbsolute(path)) return false;
  const farAt = (folder: string) => far.get(mountOf(folder, far)) ?? false;
  let links = 0;
  let at = "/";
  let isFar = farAt(at);
  // As the kernel goes: a `..` is up from where the links before it led.
  let rest = path.split("/");
  for (;;) {
    const name = rest.shift();
    if (name === undefined) return !isFar;
    if (name === "" || name === ".") continue;
    if (name === "..") {
      at = dirname(at);
      isFar = farAt(at);
      continue;
    }
    const next = join(at, name);
    // Homes may be mounted in a folder that is far itself.
    if (isFar && !`${home}/`.startsWith(`${next}/`)) return false;
    const mounted = far.get(next);
    // A mounted folder is no link, and one that is far is not asked.
    if (mounted !== undefined) {
      at = next;
      isFar = mounted;
      continue;
    }
    let target: string;
    try {
      if (!lstatSync(next).isSymbolicLink()) {
        at = next;
        continue;
      }
      target = readlinkSync(next);
    } catch {
      return true;
    }
    if (++links > MOST_LINKS) return true;
    rest = [...target.split("/"), ...rest];
    if (!isAbsolute(target)) continue;
    at = "/";
    isFar = farAt(at);
  }
}
