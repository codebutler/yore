// What a Mac program deletes or writes over. The engine works on the real files
// itself, so it sets the old ones aside in hidden folders beside them, and adds to
// a list of its own what it put where (`--keep-list`, `--keep-prefix`). Here the
// list is read as it grows, and what is on it becomes a version or goes to the
// Trash (set-aside.ts).
//
// The list is in the Mac's folder of settings, one for each start. What its paths
// are outside the sandbox is written down beside that folder, where no Mac writes:
// if Yore or the computer went down, the next start of the app settles the rest.
// The engine is not to be trusted: each path on the list has to be in a folder that
// this Mac was given, and set-aside.ts follows no link there.
import { watch, type FSWatcher } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  createSettler,
  type SetAside,
  type SettlerOptions,
} from "../../../../sdk/system/files/internal/set-aside.ts";
import { isIn } from "../shelf/folders.ts";
import { holdFile, isFileHeld, removeHeld } from "../shelf/held.ts";

/** A folder of the sandbox, and what it is outside. */
export interface MacPlace {
  readonly inside: string;
  /** Null: the Mac was not given it. */
  readonly path: string | null;
  /** The Mac keeps what is its own there: nobody misses a file of those. */
  readonly own?: boolean;
}

/** One start of a Mac, as it is written down. */
interface KeptRun {
  /** The program's, by which it is known whether it still runs. */
  readonly id: string;
  readonly places: readonly MacPlace[];
  /** What could not be settled last time. */
  readonly left: readonly SetAside[];
}

const SETTINGS = "settings";
const PREFIX = "kept-";
/** The end of an entry on the list; each part of one ends with the first byte. */
const END = "\0\n";
/** So much is read at once, and no entry is longer. */
const MOST_BYTES = 1024 * 1024;
/** A list no Mac fills: what comes after is not read. */
const LONGEST = 64 * MOST_BYTES;

/** The list of the start `mark`, as the engine finds it in its settings. */
export const keptList = (mark: string) => PREFIX + mark;

/** Where what the Mac finds at `inside` is; null where that is no path of a file,
 *  or in no folder it was given. */
export function outside(
  places: readonly MacPlace[],
  inside: string,
): { readonly path: string; readonly own: boolean } | null {
  const parts = inside.split("/");
  if (parts.shift() !== "" || parts.some((part) => ["", ".", ".."].includes(part))) return null;
  // The one that is nearest to it counts, also when it is one the Mac may not see.
  const around = places.filter((it) => isIn(it.inside, inside));
  const nearest = Math.max(...around.map((it) => it.inside.length));
  const found = around.filter((it) => it.inside.length === nearest);
  const place = found.some(({ path }) => path === null) ? null : found.at(-1);
  // (A folder that was given is itself not to be deleted.)
  if (!place || place.path === null || place.inside === inside) return null;
  return { path: place.path + inside.slice(place.inside.length), own: place.own ?? false };
}

/** Whether the Mac finds a file at `path`, which is outside: the same rule. */
export const reaches = (places: readonly MacPlace[], path: string): boolean =>
  places.some(
    (it) =>
      it.path !== null &&
      isIn(it.path, path) &&
      outside(places, it.inside + path.slice(it.path.length))?.path === path,
  );

/** What an entry on the list says. */
export type KeptEntry =
  | { readonly kind: "aside"; readonly item: SetAside }
  | { readonly kind: "closed"; readonly folder: string; readonly path: string }
  | { readonly kind: "moved"; readonly from: string; readonly to: string };

/** Reads the entries, each with the parts
 *
 *      deleted, folder, path, seconds since the program made it or "", names before…
 *      copied, folder, path
 *      closed, folder, path
 *      moved, folder, where it is now
 *
 *  Those that lead nowhere this Mac may go are left out. */
export function keptEntries(text: string, places: readonly MacPlace[]): KeptEntry[] {
  return text.split(END).flatMap((entry): KeptEntry[] => {
    const [kind, inFolder = "", inPath = "", made = "", ...names] = entry.split("\0");
    const [folder, file] = [outside(places, inFolder), outside(places, inPath)];
    if (!folder || !file) return [];
    if (kind === "moved") return [{ kind: "moved", from: folder.path, to: file.path }];
    if (kind === "closed") return [{ kind: "closed", folder: folder.path, path: file.path }];
    const item = { path: file.path, folder: folder.path, own: file.own };
    if (kind === "copied") return [{ kind: "aside", item: { ...item, copy: true } }];
    if (kind !== "deleted") return [];
    const before = names.flatMap((name) => outside(places, name) ?? []);
    const formerly = before.map(({ path }) => path);
    const age = /^\d+$/.test(made) ? { madeAgoMs: Number(made) * 1000 } : {};
    // (A save may take the old file to a folder of the Mac's before it deletes it.)
    const own = file.own && before.every((one) => one.own);
    return [{ kind: "aside", item: { ...item, own, formerly, ...age } }];
  });
}

export interface KeptFiles {
  /** The Mac has ended: settles the rest. What fails is left for the next time. */
  over(): Promise<void>;
  /** The app ends before the Mac does. */
  stop(): Promise<void>;
}

const noteOf = (at: string, mark: string) => join(at, `${PREFIX}${mark}.json`);

/** Writes down a start that is about to be, before the Mac can touch a file. */
export async function noteKept(
  at: string,
  mark: string,
  run: Omit<KeptRun, "left"> & Partial<KeptRun>,
): Promise<void> {
  await mkdir(at, { recursive: true });
  const note = noteOf(at, mark);
  await writeFile(`${note}.new`, JSON.stringify({ left: [], ...run }));
  await rename(`${note}.new`, note);
}

/** The starts that were written down below `systems`, and are not settled. */
export async function notedKept(
  systems: string,
): Promise<{ readonly at: string; readonly mark: string; readonly id: string }[]> {
  const found = [];
  for (const name of await readdir(systems, { recursive: false }).catch(() => [])) {
    const at = join(systems, name);
    for (const file of await readdir(at).catch(() => [])) {
      const mark = /^kept-([0-9a-f]+)\.json$/.exec(file)?.[1];
      if (mark === undefined) continue;
      const run = await readNote(at, mark).catch((error: unknown) => {
        console.warn("[executor] what a Mac deleted is not known:", error);
        return null;
      });
      if (run) found.push({ at, mark, id: run.id });
    }
  }
  return found;
}

// (Only the app writes it.)
const readNote = async (at: string, mark: string) =>
  JSON.parse(await readFile(noteOf(at, mark), "utf8")) as KeptRun;

/** Follows the list of the start `mark`, of the Mac kept at `at`. `refused` is told
 *  what stays aside, for it can be neither a version nor go to the Trash. */
export async function followKept(
  at: string,
  mark: string,
  refused: (item: SetAside) => void,
  options: Pick<SettlerOptions, "waitMs"> = {},
): Promise<KeptFiles> {
  const run = await readNote(at, mark);
  const list = join(at, SETTINGS, keptList(mark));
  const left: SetAside[] = [];
  const settler = createSettler({
    ...options,
    allows: (path) => reaches(run.places, path),
    failed(item, error) {
      console.warn("[executor]", item.path, "stays in", item.folder, error);
      left.push(item);
      // (Of one from the last time that was said then.)
      if (!run.left.some(({ folder }) => folder === item.folder)) refused(item);
    },
  });
  for (const item of run.left) settler.add(item);

  let read = 0;
  /** The list is there, and what it says is not known. */
  let isUnread = false;
  async function readOn(): Promise<void> {
    const file = await holdFile(list).catch((error: unknown) => {
      // The Mac deleted nothing yet.
      if ((error as { code?: unknown } | null)?.code === "ENOENT") return null;
      throw error;
    });
    if (!file) return;
    try {
      if (!(await file.stat()).isFile()) throw new Error(`${list} is no file`);
      const bytes = Buffer.alloc(MOST_BYTES);
      while (read < LONGEST) {
        const { bytesRead } = await file.read(bytes, 0, bytes.length, read);
        const whole = bytes.subarray(0, bytesRead).lastIndexOf(END);
        // (Half an entry is still being written.)
        if (whole < 0) return;
        read += whole + END.length;
        for (const entry of keptEntries(bytes.toString("utf8", 0, whole), run.places))
          if (entry.kind === "aside") settler.add(entry.item);
          else if (entry.kind === "moved") settler.moved(entry.from, entry.to);
          else settler.closed(entry.folder, entry.path);
      }
    } finally {
      await file.close();
    }
  }
  let reading = Promise.resolve();
  const look = () =>
    (reading = reading
      .then(readOn)
      .then(() => {
        isUnread = false;
      })
      .catch(async (error: unknown) => {
        console.warn("[executor] what the Mac deleted is not known:", error);
        // (A folder or a link has nothing to say.)
        isUnread = await isFileHeld(list).catch(() => true);
      }));

  let watcher: FSWatcher | null = null;
  try {
    watcher = watch(dirname(list), (_, name) => {
      if (name === null || name === basename(list)) void look();
    });
    watcher.on("error", (error) => {
      console.warn("[executor] a Mac's list is read once it ends:", error);
    });
  } catch (error) {
    console.warn("[executor] a Mac's list is read once it ends:", error);
  }
  void look();

  const stop = async () => {
    watcher?.close();
    await reading;
    await settler.stop();
  };
  return {
    stop,
    async over() {
      watcher?.close();
      await look();
      // The app ended before it was through: the next one goes on from the list.
      if (!(await settler.over())) return;
      try {
        // First what is left, for the list tells of it too.
        if (left.length) await noteKept(at, mark, { ...run, left });
        if (isUnread) return;
        // (The Mac may have put anything in its place.)
        await removeHeld(list);
        if (!left.length) await rm(noteOf(at, mark), { force: true });
      } catch (error) {
        console.warn("[executor] a Mac's list stays:", error);
      }
    },
  };
}

/** Does `work` for each start, also when it fails for another. */
export async function eachStart<T>(
  starts: readonly T[],
  work: (start: T) => Promise<void>,
): Promise<void> {
  for (const start of starts)
    await work(start).catch((error: unknown) => {
      console.warn("[executor] what a Mac deleted is still set aside:", error);
    });
}
