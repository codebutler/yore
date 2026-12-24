// The computer's removable volumes in the file system: their folders are
// real ones, so all there is to do is say when one comes or goes.
import type { DriveHost } from "../../../platform/drives.ts";
import { invalidateFileSystem } from "./files-binding.ts";

export function announceDrives(drives: DriveHost): () => void {
  return drives.subscribe((came, went) => {
    for (const path of went) invalidateFileSystem(path, { kind: "unmount" });
    for (const path of came) invalidateFileSystem(path, { kind: "mount" });
  });
}
