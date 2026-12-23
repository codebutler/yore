// The versions of an earlier file of the same name, offered the same way
// wherever a file's versions are shown (the History panel, Filer's Version
// History). Nothing says whether both are one document: the user does.

import { alertDialog, type DialogParent } from "../../dialog.ts";
import { earlierVersions, takeOverVersions } from "../../files/internal/real-file-versions.ts";

/** What to say of them, or null when there are none. */
export async function earlierOffer(id: string): Promise<string | null> {
  const count = await earlierVersions(id).catch(() => 0);
  if (count === 0) return null;
  return `An earlier file of this name has ${count === 1 ? "1 version" : `${String(count)} versions`}.`;
}

/** Makes them the file's; whether it did. */
export async function takeOver(id: string, parent: DialogParent): Promise<boolean> {
  try {
    await takeOverVersions(id);
    return true;
  } catch (error) {
    console.error("[file-history] taking over failed:", error);
    const why = error instanceof Error ? error.message : String(error);
    await alertDialog(`The versions could not be taken over.\n\n${why}`, {
      parent,
      title: "Take Over",
    });
    return false;
  }
}
