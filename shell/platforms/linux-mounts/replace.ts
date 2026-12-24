// One file takes another's place, on a side that may delete first what has the
// name, or that takes two spellings for one name and tells of them as of two.
// Nothing is deleted before both files are seen to be there, and whatever goes
// wrong in between, each has a name that the user finds.
import { randomUUID } from "node:crypto";
import { extname } from "node:path";
import type { FileFacts } from "../../../sdk/platform/native/linux/fuse/files.ts";
import { YoreError } from "../../../sdk/std/errors.ts";

/** Tells the user that what was at `path` has the name of `aside` now. */
export type SayAside = (path: string, aside: string) => void;

/** What it is done with. Paths begin with "/". */
export interface Steps {
  /** Rejects where something has the name `to`. */
  readonly move: (from: string, to: string) => Promise<void>;
  /** Asks the other side, never something that was kept. Null: there is none. */
  readonly look: (path: string) => Promise<FileFacts | null>;
  /** Of a folder only an empty one. */
  readonly remove: (path: string, kind: FileFacts["kind"]) => Promise<void>;
}

/** Names may be so long everywhere, in bytes. */
const MOST = 240;

/** Another name for a while. It shows the first one and is no hidden name, for
 *  whoever finds the file under it; and it has the same end, by which a phone
 *  tells what a file is. */
export function asideOf(name: string): string {
  const last = extname(name);
  const end = Buffer.byteLength(last) > 20 ? "" : last;
  const mark = `.${randomUUID().slice(0, 8)}${end}`;
  const letters = Array.from(name.slice(0, name.length - end.length));
  while (Buffer.byteLength(letters.join("") + mark) > MOST) letters.pop();
  return letters.join("") + mark;
}

const isAlike = (one: FileFacts | null, other: FileFacts | null) =>
  one?.kind === other?.kind && one?.size === other?.size;

/** What a side says to a move from a name with nothing behind it. */
const REFUSED: ReadonlySet<unknown> = new Set(["ENOENT", "EACCES", "EIO", "ENOTSUP", "EEXIST"]);

/** Has `from` take the place of `to`, where something is. Rejects with `EEXIST`
 *  when the two are one item. */
export async function replaceInSteps(
  { move, look, remove }: Steps,
  from: string,
  to: string,
  say: SayAside,
): Promise<void> {
  const [own, there] = [await look(from), await look(to)];
  if (!own) throw new YoreError(from, "ENOENT");
  if (!there) return move(from, to);
  const at = to.lastIndexOf("/") + 1;
  const aside = to.slice(0, at) + asideOf(to.slice(at));

  /** The user hears the other name, unless there is surely nothing under it. */
  const sayWhere = async () => {
    const is = await look(aside).catch(() => "unknown");
    if (is) say(to, aside);
  };
  /** What was set aside has its name again, or the user hears the other one. */
  const putBack = async () => {
    try {
      // (Something may have the name by now: that stays.)
      await move(aside, to);
      return;
    } catch (error) {
      console.warn("[yore-mounts] a file keeps another name:", aside, String(error));
    }
    // (It may never have come to that.)
    await sayWhere();
  };

  try {
    await move(to, aside);
  } catch (error) {
    // (The answer may be what was lost.)
    await putBack();
    throw error;
  }
  try {
    await move(from, to);
  } catch (error) {
    await putBack();
    // Were they one, nothing was at `from` any more.
    if (isAlike(own, there) && REFUSED.has((error as { code?: unknown } | null)?.code))
      throw new YoreError(to, "EEXIST", { cause: error });
    throw error;
  }
  const seen = async (path: string) => look(path).catch(() => null);
  const [now, kept] = [await seen(to), await seen(aside)];
  if (!isAlike(now, own) || !isAlike(kept, there)) {
    await putBack();
    if (!isAlike(now, own))
      throw new YoreError("The server doesn’t show the file under its new name", "EIO");
    return;
  }
  try {
    await remove(aside, there.kind);
  } catch (error) {
    console.warn("[yore-mounts] a file that was replaced stays:", aside, String(error));
    // (Only the answer may be what was lost.)
    await sayWhere();
  }
}
