// "Clear History…" of one file, asked the same way wherever its versions are
// shown (the History panel, Filer's Version History).

import { alertDialog, confirmDialog, type DialogParent } from "../../dialog.ts";
import { clearFileHistory } from "../../files/history.ts";

/** Asks, and deletes every older version of the file `id`; whether it did. */
export async function askToClearHistory(id: string, parent: DialogParent): Promise<boolean> {
  const sure = await confirmDialog(
    "Delete every older version of this file, the named ones too? The file stays as it is now. This cannot be undone.",
    { parent, title: "Clear History", okLabel: "Clear" },
  );
  if (!sure) return false;
  try {
    await clearFileHistory(id);
    return true;
  } catch (error) {
    console.error("[file-history] clearing failed:", error);
    const why = error instanceof Error ? error.message : String(error);
    await alertDialog(`The history could not be cleared.\n\n${why}`, {
      parent,
      title: "Clear History",
    });
    return false;
  }
}
