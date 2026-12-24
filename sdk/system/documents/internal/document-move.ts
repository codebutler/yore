// Giving a document's file another name or folder. Another file that has the
// name is never replaced unasked, and what is replaced goes to the Trash. The
// dialogs are the caller's, so this is tested with none.
import { isRespelled } from "../../../platform/respelled.ts";
import type { AppVfs } from "../../files/internal/vfs-instance.ts";

type MoveFiles = Pick<AppVfs, "move" | "moveToTrash" | "restoreFromTrash">;

const codeOf = (error: unknown): unknown => (error as { code?: unknown } | null)?.code;

/**
 * Moves the file at `from` to `to`, to another drive too. Where another item
 * has that name `confirmReplace` is asked, and it goes to the Trash. False
 * when the answer is no; nothing has changed then.
 */
export async function moveDocumentFile(
  files: MoveFiles,
  from: string,
  to: string,
  confirmReplace: (to: string) => Promise<boolean>,
): Promise<boolean> {
  try {
    await files.move(from, to, { acrossVolumes: true });
    return true;
  } catch (error) {
    // (Under another spelling it may be the document itself: never replaced.)
    if (codeOf(error) !== "EEXIST" || isRespelled(from, to)) throw error;
  }
  if (!(await confirmReplace(to))) return false;
  const trashed = await files.moveToTrash(to);
  try {
    await files.move(from, to, { acrossVolumes: true });
  } catch (error) {
    // Nothing took its place: it goes back.
    await files.restoreFromTrash(trashed).catch((failure: unknown) => {
      console.warn("[document] what was to be replaced stays in the Trash:", failure);
    });
    throw error;
  }
  return true;
}

/** Moves the file at `from` into `folder` under `name`, or `name` with a
 *  number where that is taken, and answers where it is. */
export async function moveToFreeName(
  files: Pick<AppVfs, "move" | "uniqueName">,
  from: string,
  folder: string,
  name: string,
): Promise<string> {
  for (let tries = 1; ; tries++) {
    const to = `${folder}/${await files.uniqueName(folder, name)}`;
    try {
      await files.move(from, to, { acrossVolumes: true });
      return to;
    } catch (error) {
      // Another program took the name meanwhile: the next one, then.
      if (codeOf(error) !== "EEXIST" || tries >= 5) throw error;
    }
  }
}

/** Why something could not be done to a document's file, for the user. */
export function fileFailureReason(error: unknown): string {
  switch (codeOf(error)) {
    case "EACCES":
    case "EPERM":
      return "You don't have permission to do that there.";
    case "EROFS":
      return "Nothing can be changed there: it is read-only.";
    case "ENOSPC":
    case "EDQUOT":
      return "There is not enough room there.";
    case "ENOENT":
      return "The file or folder is gone.";
    case "EXDEV":
      return "It can’t be moved there. Copy it instead.";
    case "EEXIST":
      return "Something there has that name already.";
    default:
      return error instanceof Error ? error.message : String(error);
  }
}
