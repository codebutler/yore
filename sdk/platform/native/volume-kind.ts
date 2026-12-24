// What stands behind a folder: a disk of this computer, another computer that
// the system speaks to, or a program (FUSE). It goes by what the file system
// says it is (`statfs`), never by where it is.
import { statfs } from "node:fs/promises";

export type VolumeKind = "disk" | "server" | "program";

const FUSE = 0x65735546;
/** NFS, SMB (its three names), 9P, Ceph, AFS and Coda, on Linux. */
const SERVERS: ReadonlySet<number> = new Set([
  0x6969, 0x517b, 0xff534d42, 0xfe534d42, 0x01021997, 0x00c36400, 0x5346414f, 0x73757245,
]);

/** Of the `type` that Linux's `statfs` says. */
export function kindOfType(type: number): VolumeKind {
  const number = type >>> 0;
  if (number === FUSE) return "program";
  return SERVERS.has(number) ? "server" : "disk";
}

/** The kind of the volume that the folder at `path` is on. One that does not
 *  say (a server that tells nobody how much room it has) counts as a program,
 *  with which most care is taken. */
export async function volumeKind(path: string): Promise<VolumeKind> {
  try {
    const { type } = await statfs(path);
    if (process.platform === "linux") return kindOfType(type);
    // A Mac's numbers say nothing by themselves: only what is of the system
    // disk's kind is sure to be a disk.
    return type === (await statfs("/")).type ? "disk" : "server";
  } catch {
    return "program";
  }
}
