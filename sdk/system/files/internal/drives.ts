// The computer's removable volumes and file servers in the file system: their
// folders are real ones, so all there is to do is say when one comes or goes.
import type { DriveHost } from "../../../platform/drives.ts";
import type { FileServersHost } from "../../../platform/file-servers.ts";
import { invalidateFileSystem } from "./files-binding.ts";

export function announceDrives(drives: DriveHost): () => void {
  return drives.subscribe((came, went) => {
    for (const path of went) invalidateFileSystem(path, { kind: "unmount" });
    for (const path of came) invalidateFileSystem(path, { kind: "mount" });
  });
}

/** The same of the folders of file servers. */
export function announceServers(servers: FileServersHost): () => void {
  const now = () => servers.read().flatMap(({ path }) => (path === null ? [] : [path]));
  let there = now();
  return servers.subscribe(() => {
    const before = there;
    there = now();
    for (const path of before)
      if (!there.includes(path)) invalidateFileSystem(path, { kind: "unmount" });
    for (const path of there)
      if (!before.includes(path)) invalidateFileSystem(path, { kind: "mount" });
  });
}
