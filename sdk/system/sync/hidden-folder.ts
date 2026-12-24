// The question before a hidden folder is synced. People keep their settings alike
// on their own computers that way, so it is allowed, where sharing one is not.
// The service asks it for a program; Settings ▸ Sync asks it of its own window.
import { confirmDialog, type MessageDialogOptions } from "../dialog.ts";
import { appDataFolder, folder } from "../files.ts";
import { realPathOf } from "../files/internal/files-binding.ts";
import { forDesktop } from "../program/internal/calling.ts";
import { isHiddenBelow, programData } from "../sharing/internal/reserved.ts";
import { whereItLeads } from "../sharing/internal/where-it-leads.ts";

/** Whether `path` really is in the folder that holds the programs' data, which
 *  may itself be in a hidden one: a program syncs its own (a calendar). */
async function isProgramData(path: string): Promise<boolean> {
  try {
    return await forDesktop(async () => {
      const [real, data] = await Promise.all([
        realPathOf(path),
        realPathOf(programData({ appDataFolder })),
      ]);
      return real !== null && data !== null && real.startsWith(`${data}/`);
    });
  } catch {
    return false;
  }
}

/** Whether the folder `path` may be synced: asks the user when it is a hidden
 *  one, in one, or a link to one. */
export async function agreesToSync(
  path: string,
  options: Pick<MessageDialogOptions, "parent" | "signal"> = {},
): Promise<boolean> {
  if (!isHiddenBelow(path, folder("home")) && (await whereItLeads(path)) !== "hidden") return true;
  if (await isProgramData(path)) return true;
  const name = path.slice(path.lastIndexOf("/") + 1);
  return confirmDialog(`“${name}” can hold passwords and keys. Sync it anyway?`, {
    title: "Sync Hidden Folder",
    okLabel: "Sync",
    cancelLabel: "Cancel",
    defaultButton: "cancel",
    ...options,
  });
}
