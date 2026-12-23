// Puts a finished download where the user had it replace a file.
import { move, moveToTrash, restoreFromTrash, stat } from "../../system/files.ts";
import { notify } from "../../system/notify.ts";

const nameOf = (path: string) => path.replace(/^.*\//, "");

/** The file at `path` goes to the Trash, and the download at `made` comes in
 *  its place. When that fails both stay where they are, and the user is told:
 *  false. */
export async function replaceByDownload(
  made: string,
  path: string,
  tell: (text: string) => unknown = notify,
): Promise<boolean> {
  let trashed: string | null = null;
  try {
    if (await stat(path)) trashed = await moveToTrash(path);
    await move(made, path);
    return true;
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    // It is safe in the Trash if it cannot come back.
    if (trashed) await restoreFromTrash(trashed).catch(() => {});
    tell(`“${nameOf(path)}” was not replaced: ${why}. The download is “${nameOf(made)}”`);
    return false;
  }
}
