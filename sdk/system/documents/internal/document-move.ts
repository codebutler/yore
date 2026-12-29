// Giving a document's file another name or folder. The file goes by its id: what
// has its path by then is another. Another file that has the name is never
// replaced unasked, and what is replaced goes to the Trash. The dialogs are the
// caller's, so this is tested with none.
import { YoreError } from "../../../std/errors.ts";
import type { AppVfs } from "../../files/internal/vfs-instance.ts";

type MoveFiles = Pick<
  AppVfs,
  "moveToTrash" | "pathFor" | "renameById" | "restoreFromTrash" | "stat"
>;

const codeOf = (error: unknown): unknown => (error as { code?: unknown } | null)?.code;

async function pathOf(files: Pick<AppVfs, "pathFor">, id: string): Promise<string> {
  const path = await files.pathFor(id);
  if (path === null) throw new YoreError(`ENOENT: id ${id}`, "ENOENT");
  return path;
}

/** The folder that is at `path` now. */
async function folderAt(files: Pick<AppVfs, "stat">, path: string): Promise<string> {
  const id = (await files.stat(path))?.id;
  if (!id) throw new YoreError(`ENOENT: ${path}`, "ENOENT");
  return id;
}

const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const dirname = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
const itemIn = (folder: string, name: string) => `${folder === "/" ? "" : folder}/${name}`;

/**
 * Gives the document `id` the name `to.name`, or moves it into `to.folder`, on
 * another drive too. Where another item has that name `confirmReplace` is asked,
 * and that very item goes to the Trash. False when the answer is no; nothing has
 * changed then.
 */
export async function moveDocumentFile(
  files: MoveFiles,
  id: string,
  to: { readonly name: string } | { readonly folder: string },
  confirmReplace: (to: string) => Promise<boolean>,
): Promise<boolean> {
  const parentId = "folder" in to ? await folderAt(files, to.folder) : undefined;
  const go = () =>
    files.renameById(id, "folder" in to ? { parentId, acrossVolumes: true } : { name: to.name });
  for (let tries = 1; ; tries++) {
    try {
      await go();
      return true;
    } catch (error) {
      // (Where only the spelling of its name would change, it is not EEXIST.)
      if (codeOf(error) !== "EEXIST" || tries > 5) throw error;
    }
    const path = await pathOf(files, id);
    const target =
      "folder" in to
        ? itemIn(await pathOf(files, parentId ?? ""), basename(path))
        : itemIn(dirname(path), to.name);
    const there = await files.stat(target);
    // (It is gone again: the name is free.)
    if (!there?.id) continue;
    // The document itself, under another spelling or another name: it is never in
    // its own way, nor put in the Trash.
    if (there.id === id) throw new YoreError(`EEXIST: ${target} is ${path}`, "EEXIST");
    if (!(await confirmReplace(target))) return false;
    // While the user was asked the document went elsewhere: that one is not in its way.
    if ((await files.pathFor(id)) !== path) continue;
    let trashed: string;
    try {
      trashed = await files.moveToTrash(target, target, { id: there.id });
    } catch (error) {
      // Another one is there than the user was asked about.
      if (codeOf(error) === "EBUSY") continue;
      throw error;
    }
    try {
      await go();
      return true;
    } catch (error) {
      // Nothing took its place: it goes back.
      await files.restoreFromTrash(trashed).catch((failure: unknown) => {
        console.warn("[document] what was to be replaced stays in the Trash:", failure);
      });
      throw error;
    }
  }
}

/** Moves the document `id` into `folder` under `name`, or `name` with a number
 *  where that is taken, and answers where it is. */
export async function moveToFreeName(
  files: Pick<AppVfs, "renameById" | "stat" | "uniqueName">,
  id: string,
  folder: string,
  name: string,
): Promise<string> {
  const parentId = await folderAt(files, folder);
  for (let tries = 1; ; tries++) {
    const free = await files.uniqueName(folder, name);
    try {
      const there = await files.renameById(id, { name: free, parentId, acrossVolumes: true });
      return there.path ?? itemIn(folder, free);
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
    case "EBUSY":
    case "EMOVED":
      return "Another program replaced the file or its folder.";
    case "EXDEV":
      return "It can’t be moved there. Copy it instead.";
    case "EEXIST":
      return "Something there has that name already.";
    default:
      return error instanceof Error ? error.message : String(error);
  }
}
