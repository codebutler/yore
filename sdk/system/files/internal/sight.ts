// What was at a path when somebody looked, for who looks, decides, and only then
// changes what is there (Sync). Between the look and the change other programs
// go on: they save the file, or put another folder in the place of its own.
//
// So each change here is for the item that was seen, in the folder it was seen
// in: a file with the size and the time it had. Where something else is by the
// time it is changed, nothing is done and the change rejects with `EBUSY`. Who
// asked for it looks again then, and decides anew.
import { YoreError } from "../../../std/errors.ts";

//
// Who knows what the file held says so (`IsContent`): that is read again before a
// file is deleted for another in its place, for a size and a time do not always
// tell of a save.
export interface Sight {
  /** Null: nothing was there. */
  readonly item: {
    readonly type: "file" | "folder";
    readonly size: number | undefined;
    readonly modifiedAt: number | undefined;
    readonly isLink: boolean;
  } | null;
  /** Whether the folder around it was there. */
  readonly hasFolder: boolean;
  /** Has a file with these bytes take the place of what was seen. A link is not
   *  replaced (`ELOOP`), and nothing is written where one leads. */
  readonly write: (blob: Blob) => Promise<void>;
  /** Makes the folder, where nothing was. */
  readonly mkdir: () => Promise<void>;
  /** Gives it another name in its folder that nothing has (`EEXIST`). */
  readonly rename: (name: string) => Promise<Renamed>;
  /** `inside`: for a folder, all that is in it, by the way to each; it goes
   *  only with that. */
  readonly moveToTrash: (inside: ReadonlyMap<string, Sight>) => Promise<void>;
  /** Whether it is at `path` now, as it was seen. */
  readonly isAt: (path: string) => Promise<boolean>;
}

export interface Renamed {
  /** The place it left, with nothing in it. */
  readonly left: Sight;
  readonly there: Sight;
}

/** What was seen is not what is there any more. */
export const notAsSeen = (path: string) =>
  new YoreError(`EBUSY: ${path} is not as it was seen`, "EBUSY");

/** Whether a change was not done for that reason, or because something has the
 *  new name by now. */
export const isNotAsSeen = (error: unknown): boolean =>
  error instanceof Error && "code" in error && (error.code === "EBUSY" || error.code === "EEXIST");

/** Whether all that is in the folder at `path` is of `inside`, as it was seen. */
export async function hasOnlySeen(
  path: string,
  inside: ReadonlyMap<string, Sight>,
  list: (path: string) => Promise<readonly { readonly name?: unknown; readonly type?: unknown }[]>,
  way = "",
): Promise<boolean> {
  for (const entry of await list(path)) {
    const [at, rel] = [`${path}/${String(entry.name)}`, `${way}${String(entry.name)}`];
    const seen = inside.get(rel);
    if (!seen || !(await seen.isAt(at))) return false;
    if (entry.type === "folder" && !(await hasOnlySeen(at, inside, list, `${rel}/`))) return false;
  }
  return true;
}
