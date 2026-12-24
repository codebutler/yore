// Putting a version of a file back, asked the same way wherever that is done
// (a document's Revert to, Filer's Version History).

import { confirmDialog, type DialogParent } from "../../dialog.ts";
import type { RestoreOptions } from "../../files.ts";
import { isNotKept } from "../../files/history.ts";

/** Runs `restore`. Where what the file holds now cannot be kept first, says
 *  why, and restores only when the user wants it all the same; whether it was
 *  restored. */
export async function restoreOrAsk(
  restore: (options: RestoreOptions) => Promise<unknown>,
  parent: DialogParent,
): Promise<boolean> {
  try {
    await restore({});
    return true;
  } catch (error) {
    if (!isNotKept(error)) throw error;
    const why = error instanceof Error ? error.message : String(error);
    const anyway = await confirmDialog(
      `${why}\n\nRestore anyway? What is in the file now will be lost.`,
      { parent, title: "Restore", okLabel: "Restore Anyway", destructive: true },
    );
    if (!anyway) return false;
    await restore({ anyway: true });
    return true;
  }
}
