// Whether a file is near: on a disk of this computer, not behind a server or
// a program that may never answer. Whoever asks for a file there waits in the
// kernel, and nothing ends that wait. So where another program names a file,
// the desktop first looks at which file system it is on, without asking it.
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, resolve } from "node:path";

/** Another computer's files, and those a program gives (every `fuse.…`; a disk
 *  with a driver of that kind is a `fuseblk`). An `autofs` mounts one when it
 *  is looked at. */
const FAR = /^(fuse|fuse\..*|nfs\d*|cifs|smb\d*|smbfs|9p|ceph|afs|ncpfs|coda|lustre|autofs)$/;
/** As many links as the kernel follows. */
const MOST_LINKS = 40;

const mountPath = (written: string) =>
  // (A space, a tab, a line's end and a backslash are written in octal.)
  written.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)));

/** Which folders of a `/proc/self/mountinfo` are far; one mounted over another
 *  is the later one. */
export function farFolders(mountinfo: string): ReadonlyMap<string, boolean> {
  const folders = new Map<string, boolean>();
  for (const line of mountinfo.split("\n")) {
    const [about, source] = line.split(" - ");
    const top = about?.split(" ")[4];
    const type = source?.split(" ")[0];
    if (top && type) folders.set(mountPath(top), FAR.test(type));
  }
  return folders;
}

/** What is mounted now. Where the system does not say, nothing is far. */
function foldersNow(): ReadonlyMap<string, boolean> {
  try {
    return farFolders(readFileSync("/proc/self/mountinfo", "utf8"));
  } catch {
    return new Map();
  }
}

/** Whether `path`, and all it leads through, is near. A file that is not there
 *  is as near as its folder. */
export function isNear(
  path: string,
  folders: ReadonlyMap<string, boolean> = foldersNow(),
): boolean {
  if (!isAbsolute(path)) return false;
  let links = 0;
  let at = "/";
  let isFar = folders.get("/") ?? false;
  let rest = normalize(path).split("/").filter(Boolean);
  for (;;) {
    if (isFar) return false;
    const name = rest.shift();
    if (name === undefined) return true;
    const next = join(at, name);
    const mounted = folders.get(next);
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
    rest = [...resolve(dirname(next), target).split("/").filter(Boolean), ...rest];
    at = "/";
    isFar = folders.get("/") ?? false;
  }
}
