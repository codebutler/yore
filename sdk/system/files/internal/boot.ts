// The VFS's boot step: open the user store, then make sure the standard
// /Home folders exist. Idempotent: ensures the user folders exist and
// migrates legacy top-level ones on first boot; later boots leave the
// desktop alone, even if the registry changed (new apps surface only via
// the Start menu).
//
// Under internal/: not public API, and never read by the Wren binding
// generator (.claude/rules/wren.md § One public API).

import { userFS } from "./user-fs.ts";
import {
  appFolderIcon,
  list,
  mkdir,
  move,
  patch,
  remove,
  stat,
  type FileIcon,
} from "../../files.ts";

// Always go through mkdir (which routes to the backend's idempotent
// mkdir). Gating on stat() would skip mkdir for synthetic intermediate
// folders that the dispatcher reports as existing even though the
// backend has no record for them, leaving subsequent ensureFolder calls
// on children to ENOENT on the missing parent in the backend.
async function ensureFolder(path: string, opts?: { icon?: FileIcon }) {
  await mkdir(path, opts);
}

/** Seeds the user folders and migrates legacy ones (boot). */
export async function init(): Promise<void> {
  await userFS.init();
  await ensureFolder("/Home/Desktop", { icon: appFolderIcon("px-grid-2x2") });
  await ensureFolder("/Home/Documents", { icon: appFolderIcon("px-file-text") });
  await ensureFolder("/Home/Music", { icon: appFolderIcon("px-music") });
  await ensureFolder("/Home/Movies", { icon: appFolderIcon("px-video") });
  await ensureFolder("/Home/Games", { icon: appFolderIcon("px-gamepad") });
  await ensureFolder("/Home/Shared", { icon: appFolderIcon("px-users") });
  await ensureFolder("/Home/Sync", { icon: appFolderIcon("px-sync") });
  await ensureFolder("/Home/Trash", { icon: { base: "px-trash" } });
  // /Home/Library — conventional umbrella for app data
  // (Mail/Calendar/Cards) plus the taskbar's pinned-app list. It is normal
  // user-owned /Home content: Filer may rename, move, or delete anything in
  // it. The folder remains conventionally hidden from PC's top-level view.
  //
  // App-owned subfolders here (Library/Mail, Library/Page, …) are NOT
  // seeded — each owning app creates and icons its own folder on launch
  // via mkdir(path, { icon: appFolderIcon('px-X') }). Existing users
  // see their folder icon update on the next launch of each app.
  await ensureFolder("/Home/Library", { icon: appFolderIcon("px-library") });
  const library = await stat("/Home/Library");
  if (library?.icon?.base === "px-library" && !library.icon.inside) {
    await patch("/Home/Library", { icon: appFolderIcon("px-library") });
  }
  // Migrate legacy top-level system folders into /Home/Library. The
  // owning apps stamp their icons on next launch; we just need the
  // data to be in place at the new path.
  for (const [legacy, modern] of [
    ["/Home/Mail", "/Home/Library/Mail"],
    ["/Home/Calendar", "/Home/Library/Calendar"],
    ["/Home/Cards", "/Home/Library/Cards"],
    ["/Home/Quick Launch", "/Home/Library/Launcher"],
  ]) {
    try {
      const src = await stat(legacy);
      if (!src) continue;
      const dst = await stat(modern);
      if (dst) continue;
      await move(legacy, modern);
    } catch (err) {
      console.warn("[vfs] /Home/Library migration failed:", legacy, "→", modern, err);
    }
  }
  // Launcher + Startup are system-owned (populated by system-defaults,
  // not a single app), so they're seeded here with their icons.
  await ensureFolder("/Home/Library/Launcher", { icon: appFolderIcon("px-zap") });
  await ensureFolder("/Home/Library/Startup", { icon: appFolderIcon("px-power") });
  // One-time cleanup: the original net-fs model exposed a single hard-
  // coded `/Home/Drop Box` as the writable inbox. The current model
  // (per-host sharedPaths, default `/Shared`) has replaced it. If the
  // legacy folder exists and is empty, drop it. Non-empty Drop Boxes
  // are left alone so the user can rescue anything inside.
  try {
    const items = await list("/Home/Drop Box");
    if (items.length === 0) await remove("/Home/Drop Box");
  } catch {
    /* never existed — fine */
  }
}
