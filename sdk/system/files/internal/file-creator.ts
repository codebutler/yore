// File creator — the create-side mirror of file-opener.js.
//
// Apps declare their creatable types via the registry's `creates:`
// field. createFile(spec, parentPath) is the single entry point that
// turns that declaration into a real VFS record:
//
//   1. Allocate a unique name in `parentPath` (defaults to spec.defaultName).
//   2. Either run spec.create(parentPath) — full override — or write
//      spec.defaultRecord at `parentPath/<unique-name>`.
//
// The desktop "New" submenu (and any future folder-empty-area menu)
// builds its items from creatableFiles() and calls createFile() per
// click. No app-specific code in the menu surface.

import {
  list as vfsList,
  write as vfsWrite,
  mkdir as vfsMkdir,
  patch as vfsPatch,
} from "../../files.ts";
import type { AppCreateSpec } from "../../apps.ts";

// sdk/system/files/internal's mkdir/patch signatures are mid-conversion (required/over-narrow
// params) — retype to the intended contracts.
const mkdir = vfsMkdir as (path: string, opts?: { icon?: unknown }) => Promise<unknown>;
const patch = vfsPatch as (path: string, partial: Record<string, unknown>) => Promise<unknown>;

async function uniqueName(parentPath: string, base: string) {
  const items = await vfsList(parentPath);
  const names = new Set(items.map((i) => i.name));
  if (!names.has(base)) return base;
  const ext = base.includes(".") ? (base.match(/(\.[^.]+)?$/)?.[0] ?? "") : "";
  const stem = base.replace(/(\.[^.]+)?$/, "");
  let n = 2;
  while (names.has(`${stem} ${String(n)}${ext}`)) n++;
  return `${stem} ${String(n)}${ext}`;
}

// Create a new file from a registry `creates:` spec.
//   parentPath  Where to put the new entry.
//   extras      Fields merged into the new record. Used by the desktop
//               to stamp { x, y } onto items created at the cursor.
//
// Returns the full path of the newly-created entry.
export async function createFile(
  spec: AppCreateSpec,
  parentPath: string,
  extras: Record<string, unknown> = {},
) {
  if (typeof spec.create === "function") {
    return spec.create(parentPath, extras);
  }

  const name = await uniqueName(parentPath, spec.defaultName || "New File");
  const path = parentPath.replace(/\/+$/, "") + "/" + name;
  const base = spec.defaultRecord || { type: spec.type };
  const record = { ...base, ...extras };
  if (spec.type === "folder") {
    await mkdir(path);
    // mkdir only writes { type:'folder' } — patch in any extras (x/y).
    const extraKeys = Object.keys(extras);
    if (extraKeys.length) await patch(path, extras);
  } else {
    const made = await vfsWrite(path, record);
    // A file on a real disk holds its content alone; what Yore keeps of it
    // (its place on the desktop) is told apart.
    if (Object.entries(extras).some(([key, value]) => made[key] !== value))
      await patch(path, extras);
  }
  return path;
}
