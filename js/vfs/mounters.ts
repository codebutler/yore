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

/** @type {Array<any>} */
const MOUNTERS: Array<any> = [
  {
    type: "iso",
    argForm: "<file.iso>",
    summary: "mount a disc image as a volume",
    available: () => true,
    matchesEntry: (entry: { type: string; origName: any; name: any }) =>
      entry?.type === "file" && /\.iso$/i.test(entry.origName || entry.name || ""),
    mountEntry: async (entry: { id: any; path: any }) =>
      (await import("./iso-mount.ts")).mountIso(entry),
    eject: async (path: any) => (await import("./iso-mount.ts")).ejectIso(path),
  },
  {
    type: "host",
    argForm: "host",
    summary: "pick a folder on the host computer to mount",
    available: () => typeof window !== "undefined" && "showDirectoryPicker" in window,
    mountDevice: async () => (await import("./host-mount.js")).mountHostFolder(),
    eject: async (path: any) => (await import("./host-mount.js")).ejectHostMount(path),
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

function mounterByType(type: any) {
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
export async function mountEntry(entry: { type?: string; name?: string; path: any }) {
  for (const m of MOUNTERS) {
    if (m.available() && m.matchesEntry?.(entry)) return m.mountEntry(entry);
  }
  const forms = listMounters()
    .map((m) => m.argForm)
    .join(", ");
  throw new Error(`${entry.path}: not a mountable volume (try ${forms})`);
}

// Eject `path` from whichever mounter owns it. Each eject() checks its
// own active-mounts table, so probing every type is safe.
export async function ejectVolume(path: any) {
  for (const m of MOUNTERS) {
    if (m.available() && (await m.eject(path))) return true;
  }
  return false;
}
