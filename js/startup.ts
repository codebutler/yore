// Startup folder — /Home/Library/Startup. Every entry the user puts
// here is opened at boot via the standard file-opener, so dropping in
// an alias to an app, a folder, or a document makes it auto-launch on
// next login. Default seed populated by js/system-defaults.js.
//
// Replaces the old `eager: true` manifest flag — apps no longer carry
// a boot-time hook; the OS just opens whatever the user has placed in
// the Startup folder.

import { list as vfsList, mkdir as vfsMkdir } from "./vfs/index.ts";
import { openEntry } from "./file-opener.ts";

const STARTUP_DIR = "/Home/Library/Startup";

// Ensure the folder exists so Filer surfaces it under Library — even
// when empty. Idempotent. mkdir creates the leaf only, so we walk the
// intermediate folder too.
async function ensureStartupFolder() {
  try {
    await vfsMkdir("/Home/Library");
  } catch (err) {
    if (err?.code !== "EEXIST" && err?.code !== "EISDIR") throw err;
  }
  try {
    await vfsMkdir(STARTUP_DIR);
  } catch (err) {
    if (err?.code !== "EEXIST" && err?.code !== "EISDIR") throw err;
  }
}

export async function runStartupItems() {
  await ensureStartupFolder();
  let items = [];
  try {
    items = await vfsList(STARTUP_DIR);
  } catch {
    return;
  }
  // Sort by name for predictable launch order. Folders / aliases /
  // shortcuts all route through openEntry, which already knows how to
  // dispatch each type — there's nothing startup-specific in here.
  items.sort((a: { name: any; }, b: { name: any; }) => (a.name || "").localeCompare(b.name || ""));
  for (const entry of items) {
    try {
      await openEntry(entry);
    } catch (e) {
      console.error("[startup] failed to open", entry.path, e);
    }
  }
}
