// The real icon of a file inside an archive, from the same plugins and the
// same detection a file in the VFS gets (classic Mac icon resources, Windows
// PE icons). A new icon plugin reaches archives with no change here.

import { detectBytes } from "../../../system/files/detect.ts";
import { pluginsClaiming } from "../../../system/files/plugins.ts";
import type { ArchiveEntry } from "../../archive.ts";

// A plugin that needs the file's data (a Windows program) reads all of it, so
// a larger file is not unpacked just for its icon. Resource forks are small.
const MAX_DATA_BYTES = 64 * 1024 * 1024;

/** `entry`'s own icon as a data URL, or null when it has none. */
export async function entryIcon(
  entry: ArchiveEntry,
  read: (path: string) => Promise<Uint8Array<ArrayBuffer>>,
  resourceFork: (path: string) => Promise<Uint8Array<ArrayBuffer> | null>,
): Promise<string | null> {
  const { name, size, path, mac } = entry;
  if (!pluginsClaiming({ type: "file", name, origName: name, macType: mac?.type }).length)
    return null;
  const fork = mac?.rsrcLen ? await resourceFork(path) : null;
  const found = await detectBytes({
    name,
    size,
    macType: mac?.type,
    macCreator: mac?.creator,
    finderFlags: mac?.finderFlags,
    rsrc: fork?.length ? new Blob([fork]) : null,
    readData: async () => (size > MAX_DATA_BYTES ? null : new Blob([await read(path)])),
  });
  const icon = found?.icon;
  return icon && typeof icon === "object" && typeof icon.fileImg === "string" ? icon.fileImg : null;
}
