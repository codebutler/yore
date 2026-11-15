// ISO mounting service — glues an .iso file in the VFS to a mounted
// removable volume at <base>/<Volume Name> (base defaults to "" → the
// computer root, Mac-style; package installs pass base="/Discs").
//
// Double-clicking an .iso routes here from file-opener.js; "Eject" in
// the icon context menu routes back through ejectIso(). Mounts are
// session-scoped — a reload starts with no discs mounted, which keeps
// eject trivial and avoids stale references to deleted source files.

import { readBlob, stat, unmount, isEjectable } from "../../files.ts";
import { mount } from "./mount-table.ts";
import { parseIso } from "./iso9660.ts";
import { createIsoFs } from "./backends/iso-fs.ts";

// A VFS file record for the .iso being mounted — only the fields this
// module reads. Matches the shape stat()/list() entries carry throughout
// js/vfs (see sdk/system/files/internal/user-fs.js's record-type doc comment).
export interface MountableEntry {
  id?: string;
  path: string;
  origName?: string;
  name?: string;
}

let counter = 0;
const active = new Map<string, { sourceId: string | null }>(); // mountPath → { sourceId }

// Volume label → a usable root folder name. ISO labels are often
// ALL-CAPS d-characters; fall back to the file's stem when blank.
function volumeName(label: string, entry: MountableEntry) {
  let name = (label || "").trim();
  if (!name) {
    name = (entry.origName || entry.name || "Untitled Disc").replace(/\.iso$/i, "");
  }
  return name.replace(/[/\\]/g, "_").slice(0, 64) || "Untitled Disc";
}

async function freeMountPath(name: string, base = "") {
  let candidate = base + "/" + name;
  for (let n = 2; await stat(candidate); n++) candidate = `${base}/${name} ${String(n)}`;
  return candidate;
}

// Mount the ISO backing `entry` (a VFS file record). Re-mounting the
// same source file returns the existing volume path. Resolves to the
// mounted volume's path.
export async function mountIso(entry: MountableEntry, { base = "" } = {}) {
  for (const [path, info] of active) {
    if (entry.id && info.sourceId === entry.id) return path;
  }
  const blob = await readBlob(entry.path);
  const parsed = await parseIso(blob);
  const name = volumeName(parsed.volumeLabel, entry);
  const path = await freeMountPath(name, base);
  const fs = createIsoFs({
    blob,
    parsed,
    key: String(++counter),
    rootName: path.slice(1),
  });
  mount(path, fs, { xattrs: { "/": { icon: "px-cd" } } });
  active.set(path, { sourceId: entry.id || null });
  return path;
}

// Eject any mounted volume backed by the given source record id. Returns
// true if one was ejected. Used when re-installing a disc whose bytes
// changed (mountIso dedups by source id, so a stale mount must be dropped
// before remounting).
export function ejectBySourceId(id: string) {
  if (!id) return false;
  for (const [path, info] of active) {
    if (info.sourceId === id) {
      unmount(path);
      active.delete(path);
      return true;
    }
  }
  return false;
}

export function ejectIso(path: string) {
  if (!active.has(path)) return false;
  unmount(path);
  active.delete(path);
  return true;
}

// True when `path` is the root of a mounted disc (shows Eject in menus).
export function isMountedVolume(path: string) {
  return active.has(path) && isEjectable(path);
}
