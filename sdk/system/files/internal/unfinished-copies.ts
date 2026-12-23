// Copies to this computer that were cut off. A large file from another computer
// is made beside its place, under a hidden name of our own, and put there when
// it is whole. Each is noted before it is begun, so that the next start finds
// what a crash or a closed tab left: the part of a file goes, and one that is
// whole gets a name.

import {
  readLocalStorage,
  removeLocalStorage,
  writeLocalStorage,
} from "../../../platform/storage.ts";
import type { FileEntry } from "./entries.ts";

const NOTES = "yore.files.copying";
/** Older notes than these are given up: their disk may never come again. */
const MOST_NOTES = 50;
const OURS = /\/\.copy-[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/;

/** Where a copy to `path` is while it is made. */
interface Copy {
  readonly part: string;
  readonly path: string;
  /** How long all of it is; -1 when it is in its place already. */
  readonly size: number;
}
/** Those being made now. */
const underWay = new Set<string>();

function readNotes(): Copy[] {
  try {
    const notes: unknown = JSON.parse(readLocalStorage(NOTES) ?? "[]");
    return Array.isArray(notes) ? notes.filter(isCopy) : [];
  } catch {
    return [];
  }
}
function isCopy(note: unknown): note is Copy {
  if (typeof note !== "object" || note === null) return false;
  const { part, path, size } = note as Record<string, unknown>;
  return (
    typeof part === "string" &&
    OURS.test(part) &&
    typeof path === "string" &&
    Number.isInteger(size)
  );
}
function keep(notes: readonly Copy[]): void {
  if (notes.length === 0) removeLocalStorage(NOTES);
  else writeLocalStorage(NOTES, JSON.stringify(notes));
}
const forget = (part: string) => {
  keep(readNotes().filter((note) => note.part !== part));
};

/** Notes a copy to `path` in `folder`, before anything of it is there. `placed`
 *  says that its part is no longer needed; `over`, that it is done with, and
 *  whether nothing is left of its part. */
export function beginCopy(
  folder: string,
  path: string,
  size: number,
): {
  readonly part: string;
  readonly placed: () => void;
  readonly over: (isGone: boolean) => void;
} {
  const part = `${folder === "/" ? "" : folder}/.copy-${crypto.randomUUID()}`;
  underWay.add(part);
  keep([...readNotes(), { part, path, size }].slice(-MOST_NOTES));
  return {
    part,
    placed() {
      keep(readNotes().map((note) => (note.part === part ? { ...note, size: -1 } : note)));
    },
    over(isGone) {
      underWay.delete(part);
      if (isGone) forget(part);
    },
  };
}

/** What this needs of the filesystem. */
export interface CopyFiles {
  stat(path: string): Promise<Pick<FileEntry, "id" | "size"> | null>;
  remove(path: string): Promise<unknown>;
  patch(path: string, partial: object): Promise<unknown>;
  uniqueName(folder: string, name: string): Promise<string>;
  renameById(id: string, to: { name: string; overwrite: boolean }): Promise<unknown>;
}

/** Ends what the last run left unfinished; at the start of the desktop. What
 *  does not work is tried again at the next one, and told by the error. */
export async function endCopies(files: CopyFiles): Promise<void> {
  const errors: unknown[] = [];
  for (const { part, path, size } of readNotes()) {
    if (underWay.has(part)) continue;
    try {
      const there = await files.stat(part);
      if (there?.id && there.size === size) {
        const at = path.lastIndexOf("/");
        const name = await files.uniqueName(path.slice(0, at), path.slice(at + 1));
        await files.patch(part, { versioning: true });
        await files.renameById(there.id, { name, overwrite: false });
      } else if (there) await files.remove(part);
      // Its disk may not be there at all now.
      else if (!(await files.stat(part.slice(0, part.lastIndexOf("/")) || "/"))) continue;
      forget(part);
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) throw new AggregateError(errors, "Unfinished copies are left");
}
