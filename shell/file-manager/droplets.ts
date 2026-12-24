// What an icon does with files dropped on it when it is no folder: a droplet
// opens them, and so does a program of the computer's own, where the desktop
// has those. And what "Run" runs.
import { fileOpenersHost } from "../../sdk/platform/file-openers.ts";
import { propertyAt } from "../../sdk/std/record.ts";
import { APPS } from "../../sdk/system/apps.ts";
import type { DialogParent } from "../../sdk/system/dialog.ts";
import { folder, stat } from "../../sdk/system/files.ts";
import { isInTrash } from "../../sdk/system/files/internal/trash-path.ts";
import { openEntryWith } from "../../sdk/system/files/internal/file-opener.ts";
import {
  isDropletEntry,
  isWrenScript,
} from "../../sdk/system/scripting/internal/droplet-manifest.ts";

interface IconEntry {
  readonly id?: string;
  readonly type?: string;
  readonly path?: string | null;
  readonly name?: string;
  readonly appId?: string;
  readonly creator?: string;
  readonly launchable?: boolean;
}

/** Whether `entry` is a Wren script. A file on a real disk says so by its
 *  name. */
export function isScript(entry: IconEntry): boolean {
  if (isWrenScript(entry)) return true;
  return (
    entry.type === "file" &&
    fileOpenersHost()?.runScript !== undefined &&
    /\.wren$/i.test(entry.name ?? "")
  );
}

/** Runs the script `entry` is: in a program of its own where the computer has
 *  those, else in the desktop, where a question about it is a sheet on `parent`,
 *  the window it is run from. */
export async function runScript(entry: IconEntry, parent: DialogParent = null): Promise<void> {
  const host = fileOpenersHost();
  if (host?.runScript && entry.path) {
    await host.runScript(entry.path, []);
    return;
  }
  const { runWrenEntry } = await import("../../sdk/wren/droplets.ts");
  await runWrenEntry(entry, parent);
}

/** What opens the files dropped on `entry`; null for one that takes none. A
 *  question or a failure is a sheet on `parent`, the window the icon is in when
 *  they are dropped. */
export function dropOpener(
  entry: IconEntry,
  parent: () => DialogParent = () => null,
): ((paths: readonly string[]) => Promise<void>) | null {
  const host = fileOpenersHost();
  const { path, appId } = entry;
  if (isInTrash(path, folder("trash"))) return null;
  if (host?.runScript && path && isScript(entry))
    return (paths) => host.runScript?.(path, paths) ?? Promise.resolve();
  if (isDropletEntry(entry as Parameters<typeof isDropletEntry>[0]))
    return async (paths) => {
      const { openPathsWithDroplet } = await import("../../sdk/wren/droplets.ts");
      await openPathsWithDroplet(entry, [...paths], parent());
    };
  if (!host?.runScript || !entry.launchable || !appId) return null;
  // A program that names what it opens, or one made in Wrench.
  const app = propertyAt(APPS, appId);
  if (!app?.openMimes?.length && !app?.contextItems) return null;
  return async (paths) => {
    for (const each of paths) {
      const file = await stat(each);
      if (file) await openEntryWith(appId, file, parent());
    }
  };
}
