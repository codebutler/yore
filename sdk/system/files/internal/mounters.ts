// Mounter catalog — the registry of MOUNTABLE VOLUME TYPES, so generic
// surfaces (the terminal's `mount`/`umount`, the icon menu's Eject)
// dispatch over whatever types exist instead of hard-coding each one.
// Adding a new volume kind (zip archives, network block devices, …)
// means adding ONE entry here; the shell command, usage text, and eject
// routing pick it up automatically.
//
// Same lazy-registration idiom as app-registry.js: entries are data +
// dynamic-import thunks, so no mount service loads until it's actually
// used. The module itself is a leaf (no static imports) and bun-safe.
//
// Entry shape:
//   type         stable id; also the pseudo-device argument for picker-
//                style mounters (`mount host`)
//   argForm      how the argument reads in usage text ("<file.iso>", "host")
//   summary      one-line usage description
//   available()  false hides the type (e.g. no File System Access API)
//   matchesEntry(entry)?   claims a VFS file entry (`mount <path>` form)
//   mountEntry(entry)?     mount a claimed entry → volume path
//   mountDevice()?         picker-style mount → volume path | null (cancel)
//   eject(path)            eject if this type owns `path` → boolean

import { driveHost } from "../../../platform/drives.ts";
import { fileServersHost } from "../../../platform/file-servers.ts";
import { canPickHostDirectory } from "../../../platform/files.ts";

// A VFS file record — only the fields the mounters below read (matches
// sdk/system/files/internal/iso-mount.ts's MountableEntry, the shape stat()/list() entries
// carry throughout js/vfs).
export interface VfsFileLike {
  id?: string;
  type?: string;
  name?: string;
  origName?: string;
  /** A neighbor's volume record (the Neighbors backend marks them). */
  volume?: boolean;
  path: string;
}

interface Mounter {
  type: string;
  argForm: string;
  summary: string;
  available: () => boolean;
  matchesEntry?: (entry: VfsFileLike) => boolean;
  mountEntry?: (entry: VfsFileLike) => Promise<string>;
  mountDevice?: () => Promise<string | null>;
  eject: (path: string) => Promise<boolean>;
  /** Volumes this type has mounted outside the VFS mount table (a
   *  neighbor's session volumes live inside /Neighbors). */
  mounted?: () => Promise<MountedVolumeRow[]>;
}

/** A mounted volume as `mount` lists it. */
export interface MountedVolumeRow {
  path: string;
  backend: string;
  writable: "yes" | "partial" | "no";
  removable: boolean;
}

/** Volumes the mounters hold outside the mount table, for `mount`'s list. */
export async function listMounterVolumes(): Promise<MountedVolumeRow[]> {
  const rows: MountedVolumeRow[] = [];
  for (const m of MOUNTERS) if (m.available() && m.mounted) rows.push(...(await m.mounted()));
  return rows;
}

const isDiscImage = (entry: VfsFileLike) =>
  entry.type === "file" && /\.iso$/i.test(entry.origName || entry.name || "");

const MOUNTERS: Mounter[] = [
  {
    // The computer's own: USB sticks, discs and disc images it mounts itself.
    type: "drive",
    argForm: "<file.iso>",
    summary: "mount a disc image as a volume",
    available: () => driveHost() !== null,
    matchesEntry: isDiscImage,
    mountEntry: async (entry: VfsFileLike) => {
      const drives = driveHost();
      if (!drives) throw new Error("There are no drives here");
      return drives.mountImage(entry.path);
    },
    eject: async (path: string) => {
      const drives = driveHost();
      if (!drives?.mounted().some((drive) => drive.path === path)) return false;
      await drives.eject(path);
      return true;
    },
  },
  {
    type: "iso",
    argForm: "<file.iso>",
    summary: "mount a disc image as a volume",
    available: () => driveHost() === null,
    matchesEntry: isDiscImage,
    mountEntry: async (entry: VfsFileLike) => (await import("./iso-mount.ts")).mountIso(entry),
    eject: async (path: string) => (await import("./iso-mount.ts")).ejectIso(path),
  },
  {
    // A neighbor's session volume (/Neighbors/<host>/<volume>). Mounting
    // here never shows the sign-in sheet: a host that needs one is opened in
    // Filer first.
    type: "neighbor",
    argForm: "/Neighbors/<host>/<volume>",
    summary: "mount a neighbor's shared volume",
    available: () => true,
    matchesEntry: (entry: VfsFileLike) => entry.volume === true,
    mountEntry: async (entry: VfsFileLike) => {
      const { mountVolume } = await import("../../neighbors/internal/service.ts");
      const result = await mountVolume(entry.path, { prompt: false });
      if ("ok" in result) return result.path;
      if ("error" in result) throw new Error(`${entry.path}: ${result.error}`);
      throw new Error(`${entry.path}: needs a sign-in; open it in Filer first`);
    },
    eject: async (path: string) => {
      const { mountedVolumes, unmountVolume } = await import("../../neighbors/internal/service.ts");
      if (!mountedVolumes.get().some((v) => v.path === path)) return false;
      await unmountVolume(path);
      return true;
    },
    mounted: async () => {
      const { mountedVolumes } = await import("../../neighbors/internal/service.ts");
      return mountedVolumes.get().map((v) => ({
        path: v.path,
        backend: "neighbors",
        writable: v.readOnly ? ("no" as const) : ("yes" as const),
        removable: true,
      }));
    },
  },
  {
    // A folder of a file server. A name or a password it asks for is Filer's
    // to ask the user.
    type: "server",
    argForm: "smb://<server>/<folder>",
    summary: "mount a folder of a file server",
    available: () => fileServersHost() !== null,
    eject: async (path: string) => {
      const servers = fileServersHost();
      const server = servers?.read().find((each) => each.path === path);
      if (!server) return false;
      await servers?.disconnect(server.id);
      return true;
    },
  },
  {
    type: "afp",
    argForm: "afp://<host>/<volume>",
    summary: "mount an AppleTalk / AFP shared volume",
    available: () => true,
    eject: async (path: string) => (await import("./afp-mount.ts")).ejectAfpMount(path),
  },
  {
    type: "host",
    argForm: "host",
    summary: "pick a folder on the host computer to mount",
    available: canPickHostDirectory,
    mountDevice: async () => (await import("./host-mount.ts")).mountHostFolder(),
    eject: async (path: string) => (await import("./host-mount.ts")).ejectHostMount(path),
  },
];

// Metadata for the available mounters — drives usage/help text.
export function listMounters() {
  return MOUNTERS.filter((m) => m.available()).map(({ type, argForm, summary }) => ({
    type,
    argForm,
    summary,
    isDevice: !!mounterByType(type)?.mountDevice,
  }));
}

function mounterByType(type: string) {
  return MOUNTERS.find((m) => m.type === type && m.available()) || null;
}

// Picker-style mount by type name (`mount host`). Returns the volume
// path, null when the user cancels, or undefined when no available
// mounter answers to `type` (callers fall through to the path form).
export async function mountByType(type: string) {
  const m = mounterByType(type);
  if (!m || !m.mountDevice) return undefined;
  return m.mountDevice();
}

// Mount a VFS file entry with whichever mounter claims it. Throws when
// nothing does, naming the forms that would work.
export async function mountEntry(entry: VfsFileLike) {
  for (const m of MOUNTERS) {
    if (m.available() && m.matchesEntry?.(entry) && m.mountEntry) return m.mountEntry(entry);
  }
  const forms = listMounters()
    .map((m) => m.argForm)
    .join(", ");
  throw new Error(`${entry.path}: not a mountable volume (try ${forms})`);
}

// Eject `path` from whichever mounter owns it. Each eject() checks its
// own active-mounts table, so probing every type is safe.
export async function ejectVolume(path: string) {
  for (const m of MOUNTERS) {
    if (m.available() && (await m.eject(path))) return true;
  }
  return false;
}
