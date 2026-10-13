// Startup folder — /Home/Library/Startup. Every entry the user puts
// here is opened at boot via the standard file-opener, so dropping in
// an alias to an app, a folder, or a document makes it auto-launch on
// next login. Default seed populated by shell/system-defaults.ts.
//
// Replaces the old `eager: true` manifest flag — apps no longer carry
// a boot-time hook; the OS just opens whatever the user has placed in
// the Startup folder.
//
// Skipped entirely when welcomeSuppressed() is true (`?welcome=0`,
// webdriver, or the localStorage flags) — see sdk/system/environment/internal/boot-flags.ts.

import { list as vfsList, mkdir as vfsMkdir } from "../sdk/system/files.ts";
import { openEntry, type OpenableEntry } from "../sdk/system/files/internal/file-opener.ts";
import { welcomeSuppressed } from "../sdk/system/environment/internal/boot-flags.ts";

// sdk/system/files/internal's mkdir signature is mid-conversion (required opts) — retype to
// the intended optional-opts contract.
const mkdir = vfsMkdir as (path: string, opts?: { icon?: unknown }) => Promise<unknown>;

const STARTUP_DIR = "/Home/Library/Startup";

// Ensure the folder exists so Filer surfaces it under Library — even
// when empty. Idempotent. mkdir creates the leaf only, so we walk the
// intermediate folder too.
async function ensureStartupFolder() {
  try {
    await mkdir("/Home/Library");
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (code !== "EEXIST" && code !== "EISDIR") throw err;
  }
  try {
    await mkdir(STARTUP_DIR);
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (code !== "EEXIST" && code !== "EISDIR") throw err;
  }
}

export async function runStartupItems(onItem: (name: string) => void = () => {}) {
  // Skip Tip of the Day + welcome sticky (and anything else in Startup)
  // under automation. See boot-flags.ts / CLAUDE.md ?welcome=0.
  if (welcomeSuppressed()) return;
  await ensureStartupFolder();
  let items: OpenableEntry[] = [];
  try {
    items = await vfsList(STARTUP_DIR);
  } catch {
    return;
  }
  // Sort by name for predictable launch order. Folders / aliases /
  // shortcuts all route through openEntry, which already knows how to
  // dispatch each type — there's nothing startup-specific in here.
  items.sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  for (const entry of items) {
    try {
      onItem(entry.name || "startup item");
      await openEntry(entry);
    } catch (e) {
      console.error("[startup] failed to open", entry.path, e);
    }
  }
}
