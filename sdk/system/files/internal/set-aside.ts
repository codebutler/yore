// What another program deleted or wrote over, and set aside for Yore: an old Mac
// in its engine, one that uses a shared folder. Such a program often saves by
// writing a new file and deleting the old one, and only what comes after says
// which it was. So a file it deletes is moved into a hidden folder beside it, and
// one it writes over is copied there before. This settles what becomes of those:
//
// - A file that has its name again a while later was saved. What it held before
//   is an earlier version of it now, with those there were.
// - One whose name stays free was deleted, and goes to the Trash. (One that the
//   program itself had made a moment before was for its own use only.)
// - Where no version is kept of the new file, or none can be, the deleted one
//   goes to the Trash too. It is never dropped.
// - A copy is a version, or nothing: its file is still there. (Of one that was not
//   closed again it may be the only whole one: that is a version, or in the Trash.)
// - A folder goes to the Trash with the files that were deleted from it just before.
//
// The parts a file is kept in (a Mac's resources in a file of their own) go where
// it goes. The program may still be writing when it is asked: a file is looked at
// once nothing has changed it for a while. Who tells of the files may be a program
// in a sandbox, so a path is taken for what it is only through the open folder it
// is in (`RealFileOperations.within`), and the caller sees to it that it is in
// a folder the program was given. What lies in the folder it is kept in was put
// there by the program as well: a part is only what engines call one, and its
// place is asked about like any other (`allows`), also as the place that Put Back
// would write to.
//
// Gaps: a name is waited for as it was and as it had been (`formerly`). A file
// that comes back under its name later than that finds the old one in the Trash.
import { filePanelHost } from "../../../platform/file-panels.ts";
import { realFileOperations, REAL_WRITE_TEMP_PREFIX } from "../../../platform/real-files.ts";
import { keepAsBefore } from "./real-file-versions.ts";
import { JUST_MADE_MS, NAME_BACK_MS } from "./save-times.ts";

/** How the folders begin in which files are set aside: Filer, Sync and the
 *  neighbors pass over what is called so. */
export const ASIDE_PREFIX = `${REAL_WRITE_TEMP_PREFIX}kept-`;

/** The parts of a file that are looked at. */
const MOST_PARTS = 16;

/** A file that was set aside. */
export interface SetAside {
  /** Where it was; of a copy: where the file was when it was made. */
  readonly path: string;
  /** Where the file of a copy was closed again. */
  readonly now?: string;
  /** What it was called shortly before, the last first: a save may give the old
   *  file another name before it deletes it. */
  readonly formerly?: readonly string[];
  /** The folder it is kept in, beside `path`, under its name. Its parts are there
   *  with it, or in folders in there. */
  readonly folder: string;
  /** It is a copy: the file was written over. */
  readonly copy?: boolean;
  /** How long there had been a file, when the program that deleted it made it. */
  readonly madeAgoMs?: number;
  /** Nobody looks for it but the program: it is only thrown away. */
  readonly own?: boolean;
}

export interface SettlerOptions {
  /** How long a save may leave a name free, and how long nothing has to change a
   *  file for it to be whole. */
  readonly waitMs?: number;
  /** Whether the program may write to `path`. Nowhere else is a file looked for,
   *  given an earlier version, or said to have come from. */
  readonly allows?: (path: string) => boolean;
  /** One that could not be settled, and stays where it is. */
  readonly failed?: (item: SetAside, error: unknown) => void;
}

/** Settles the files that one program sets aside. */
export interface Settler {
  /** A file was set aside. A copy is waited with until its file is closed. */
  add(item: SetAside): void;
  /** The file at `path` is whole: nothing is waited for. */
  whole(path: string): void;
  /** The program went in the middle of writing it. */
  cutShort(path: string): void;
  /** The file that was copied into `folder` is closed, and is at `path` now. */
  closed(folder: string, path: string): void;
  /** The program gave the folder `from` the path `to`. What was set aside in it
   *  went along; each is still called by the folder it was added with. */
  moved(from: string, to: string): void;
  /** Nothing comes any more: settles all there is, and is done with it. False when
   *  it was stopped before that, and some of it is for another time. */
  over(): Promise<boolean>;
  /** Leaves what is not settled for another time. */
  stop(): Promise<void>;
}

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/"));
const codeOf = (error: unknown) => (error as { code?: unknown } | null)?.code;

/** Does `work` on what is at `paths`, by ways no link can lead elsewhere; null
 *  where one of them is not there. */
async function held<T>(
  paths: readonly string[],
  work: (by: string[]) => Promise<T>,
): Promise<T | null> {
  const ops = realFileOperations();
  const uses = paths.map((place) => ({ place }));
  try {
    return await (ops.within ? ops.within(uses, work) : work([...paths]));
  } catch (error) {
    if (codeOf(error) === "ENOENT") return null;
    throw error;
  }
}

/** The file at `path`, itself no link and no folder. */
const fileAt = (path: string) =>
  held([path], async ([by = path]) => {
    const stat = await realFileOperations().stat(by);
    return stat?.kind === "file" && !stat.link ? stat : null;
  });

/** What is in the folder at `path`; nothing where that is a link, or no folder. */
const itemsIn = async (path: string) =>
  (await held([path], async ([by = path]) => {
    const ops = realFileOperations();
    const found = await ops.stat(by);
    const items = found?.kind === "directory" && !found.link ? await ops.list(by) : [];
    return items.filter(({ stat }) => !stat.link);
  })) ?? [];

type Item = Awaited<ReturnType<typeof itemsIn>>[number];

/** Half a copy, whose program was stopped: a whole one has its file's name. */
const isUnfinished = ({ name, stat }: Item) =>
  stat.kind === "file" && name.startsWith(ASIDE_PREFIX);

/** The files that are kept in `folder`, by their paths in there. A deleted folder
 *  has the name `name`, and is no part of anything. */
async function partsIn(folder: string, name: string): Promise<string[]> {
  // The file itself before what is kept of it in a folder, whatever order the
  // disk lists them in: in the Trash the first of a name keeps it.
  const parts: string[] = [];
  const within: string[] = [];
  for (const item of await itemsIn(folder)) {
    if (item.stat.kind === "file") {
      if (!isUnfinished(item)) parts.push(item.name);
    } else if (item.name !== name)
      for (const inner of await itemsIn(`${folder}/${item.name}`))
        if (inner.stat.kind === "file" && !isUnfinished(inner))
          within.push(`${item.name}/${inner.name}`);
  }
  return [...parts.sort(), ...within.sort()].slice(0, MOST_PARTS);
}

/** A folder is deleted once nothing is in it, and what was deleted from it before
 *  is still set aside in there. Puts that back in its place, so that the folder
 *  goes to the Trash as it was. Says whether anything is in it. */
async function refill(path: string): Promise<boolean> {
  const ops = realFileOperations();
  for (const { name, stat } of await itemsIn(path)) {
    if (stat.kind !== "directory") continue;
    if (!name.startsWith(ASIDE_PREFIX)) {
      await refill(`${path}/${name}`);
      continue;
    }
    for (const item of await itemsIn(`${path}/${name}`)) {
      if (isUnfinished(item)) continue;
      for (let n = 1; ; n++) {
        const free = n === 1 ? item.name : `${item.name} ${String(n)}`;
        const [from, to] = [`${path}/${name}/${item.name}`, `${path}/${free}`];
        try {
          await held([from, to], ([by = from, toBy = to]) => ops.move(by, toBy));
          if (item.stat.kind === "directory") await refill(to);
          break;
        } catch (error) {
          if (codeOf(error) !== "EEXIST" || n >= MOST_PARTS) throw error;
        }
      }
    }
    await clear(`${path}/${name}`);
  }
  return (await itemsIn(path)).length > 0;
}

/** Removes the folder and those in it, once nothing is in them but half a copy. */
async function clear(folder: string): Promise<void> {
  const ops = realFileOperations();
  const gone: string[] = [];
  for (const item of await itemsIn(folder)) {
    const path = `${folder}/${item.name}`;
    if (item.stat.kind === "directory") {
      const inner = (await itemsIn(path)).filter(isUnfinished);
      gone.push(...inner.map(({ name }) => `${path}/${name}`), path);
    } else if (isUnfinished(item)) gone.push(path);
  }
  for (const path of [...gone, folder])
    // (A folder that is not empty stays.)
    await held([path], ([by = path]) => ops.remove(by)).catch(() => {});
}

/** The folder of `item`, which nothing is kept in any more, goes. */
async function cleared({ folder, path }: SetAside): Promise<void> {
  const isLeft = async () => (await partsIn(folder, nameOf(path))).length > 0;
  if (!(await isLeft())) await clear(folder);
  const there = await held([folder], ([by = folder]) => realFileOperations().stat(by));
  // (A link in it is no file, and nothing that was looked at.)
  if (there && !there.link) throw new Error(`${folder} is not empty yet`);
}

/** Where `path` is once the folder `from` is `to`. */
const along = (path: string, from: string, to: string) =>
  path.startsWith(`${from}/`) ? to + path.slice(from.length) : path;

/** `item`, once the folder `from` is `to`: itself where nothing of it went along. */
function movedAlong(item: SetAside, from: string, to: string): SetAside {
  const { path, folder, now, formerly = [] } = item;
  const all = [path, folder, now ?? path, ...formerly];
  if (!all.some((at) => at.startsWith(`${from}/`))) return item;
  return {
    ...item,
    path: along(path, from, to),
    folder: along(folder, from, to),
    formerly: formerly.map((at) => along(at, from, to)),
    ...(now !== undefined && { now: along(now, from, to) }),
  };
}

const isFolderAt = async (path: string) =>
  (await held([path], async ([by = path]) => {
    const stat = await realFileOperations().stat(by);
    return stat?.kind === "directory" && !stat.link;
  })) === true;

/** What comes before a file's name in those of its parts, itself included:
 *  AppleDouble's two ways, and the folders of Basilisk II. */
const PART_NAMES = ["", "%", "._", ".rsrc/", ".finf/"];

/** What the part `part` of a file called `name` is for one called `now`; null when
 *  it is no part of it, whatever else the program put there. */
function partOf(part: string, name: string, now: string): string | null {
  const before = PART_NAMES.find((it) => it + name === part);
  return before === undefined ? null : before + now;
}

export function createSettler(options: SettlerOptions = {}): Settler {
  const { waitMs = NAME_BACK_MS, allows = () => true } = options;
  interface Waiting {
    /** The folder it was added with. */
    readonly key: string;
    item: SetAside;
    timer: ReturnType<typeof setTimeout> | null;
  }
  const waiting = new Map<string, Waiting>();
  const cut = new Set<string>();
  /** The names of files that are not only the program's own: one that takes such a
   *  name was saved, however soon it is deleted. */
  const users = new Set<string>();
  /** What was deleted: a folder took along what was set aside in it before. */
  const deleted = new Set<string>();
  /** The folders that were not found once. */
  const missed = new Set<string>();
  let isStopped = false;
  let queue = Promise.resolve();

  /** Where the part `part` of what was at `path` is for the file at `at`; null
   *  where there can be none, or none the program may write to. */
  function placeOf(part: string, path: string, at: string): string | null {
    const own = partOf(part, nameOf(path), nameOf(at));
    const place = own === null ? null : `${folderOf(at)}/${own}`;
    return place !== null && allows(place) ? place : null;
  }

  /** The folder `from` is `to` now, with all that is in it. */
  function moved(from: string, to: string): void {
    // (No folder can be moved into itself.)
    if (to.startsWith(`${from}/`)) return;
    for (const entry of waiting.values()) entry.item = movedAlong(entry.item, from, to);
    for (const paths of [users, cut, deleted])
      for (const path of Array.from(paths)) {
        const now = along(path, from, to);
        if (now === path) continue;
        // (Were the old one kept, a list could double them with each entry.)
        paths.delete(path);
        paths.add(now);
      }
  }

  /** Looks for a folder that files are set aside in and that is not there, for one
   *  around it may have got another name and nobody told: no two have the same. */
  async function find({ folder }: SetAside): Promise<void> {
    if (!allows(folder) || (await isFolderAt(folder))) return;
    let gone = folder;
    let around = folderOf(gone);
    while (!(await isFolderAt(around))) {
      gone = around;
      around = folderOf(gone);
      if (!around || !allows(gone)) return;
    }
    // (Where it was is there, and it is not in it.)
    if (gone === folder) return;
    // (By their names: `list` fails for one item that cannot be looked at.)
    const names = await held([around], ([by = around]) => realFileOperations().names(by));
    for (const { name, kind } of names ?? []) {
      const now = `${around}/${name}`;
      const isFolder = kind === "directory" || kind === "unknown";
      const isOther = isFolder && !name.startsWith(ASIDE_PREFIX);
      if (!isOther || !allows(now)) continue;
      // (One that cannot be looked into says nothing of those after it.)
      if (!(await isFolderAt(along(folder, gone, now)).catch(() => false))) continue;
      moved(gone, now);
      return;
    }
  }

  /** Where the Trash is told that `part` came from. */
  function originOf(part: string, path: string): string {
    const beside = `${folderOf(path)}/${nameOf(part)}`;
    return placeOf(part, path, path) ?? (allows(beside) ? beside : path);
  }

  /** Where the file that took the place of `item` is, `at` null when there is
   *  none. Null: it, or its name, may still change. */
  async function successorOf(
    { path, now: moved = path, formerly = [] }: SetAside,
    parts: readonly string[],
    isFinal: boolean,
  ): Promise<{ at: string | null } | null> {
    for (const at of [moved, ...formerly]) {
      const now = allows(at) ? await fileAt(at) : null;
      if (!now) continue;
      const beside = async (part: string) => {
        const place = placeOf(part, path, at);
        return place === null ? null : await fileAt(place);
      };
      const all = [now, ...(await Promise.all(parts.map(beside)))];
      if (cut.has(at) && !all.some((one) => one?.size)) continue;
      const changed = Math.max(...all.map((one) => one?.modifiedAt ?? 0));
      return !isFinal && Math.abs(Date.now() - changed) < waitMs ? null : { at };
    }
    return { at: null };
  }

  async function settle(item: SetAside, isFinal: boolean): Promise<boolean> {
    const { path, formerly = [], folder, copy = false, own = false, madeAgoMs = Infinity } = item;
    if (folderOf(folder) !== folderOf(path) || !nameOf(folder).startsWith(ASIDE_PREFIX))
      throw new Error(`${folder} is no folder for what was at ${path}`);
    if (!allows(path)) throw new Error(`${path} is not the program's to delete`);
    if (!(await isFolderAt(folder))) {
      // (That its folder moved may be told in a moment.)
      if (!isFinal && !missed.has(folder)) {
        missed.add(folder);
        return false;
      }
      if (![...deleted].some((at) => folder.startsWith(`${at}/`)))
        console.warn("[set-aside]", folder, "is not there: settled before, or moved away");
      return true;
    }
    const ops = realFileOperations();
    const name = nameOf(path);
    /** What was no longer there: its folder has just moved, and all of it is
     *  looked for again. (In the end what is still in the folder is told.) */
    const vanished: string[] = [];
    const handle = async (from: string, work: (by: string) => Promise<unknown>) => {
      const done = await held([from], async ([by = from]) => {
        await work(by);
        return true;
      });
      if (done === null) vanished.push(from);
    };
    const drop = (from: string) => handle(from, (by) => ops.remove(by));
    const throwAway = (from: string, place: string) =>
      handle(from, async (by) => {
        const panels = filePanelHost();
        if (!panels) throw new Error("There is no Trash here.");
        await panels.trash(place, by);
      });
    const parts = await partsIn(folder, name);
    const inner = `${folder}/${name}`;
    // A folder: one with the same name later is another. (An empty one is gone.)
    const isFolder = (await itemsIn(folder)).some(
      (item) => item.name === name && item.stat.kind === "directory",
    );
    if (isFolder && (await refill(inner))) await throwAway(inner, path);
    else if (isFolder) await drop(inner);
    if (!parts.length || isFolder) {
      for (const part of parts) {
        const old = `${folder}/${part}`;
        if (own || partOf(part, name, name) !== null) await drop(old);
        else await throwAway(old, originOf(part, path));
      }
      if (vanished.length && !isFinal) return false;
      await cleared(item);
      return true;
    }
    const found = own ? { at: null } : await successorOf(item, parts, isFinal || copy);
    if (!found) return false;
    const successor = found.at;
    const isCut = [path, ...formerly].some((at) => cut.has(at));
    if (successor !== null && !copy) users.add(successor);
    const isUsers = [path, ...formerly].some((at) => users.has(at));
    const isPassing =
      own || (!successor && !copy && !isCut && !isUsers && madeAgoMs < JUST_MADE_MS);
    for (const part of parts) {
      const old = `${folder}/${part}`;
      let isKept = isPassing;
      const now = successor === null ? null : placeOf(part, path, successor);
      if (now !== null) {
        const isThere = (await fileAt(now)) !== null;
        isKept =
          isThere &&
          (await held([now, old], ([by = now, oldBy = old]) =>
            keepAsBefore({ path: now, by }, { path: old, by: oldBy }),
          ).catch((error: unknown) => {
            console.warn("[set-aside] no version is kept of", now, error);
            return false;
          })) === true;
        // (Its file has what was written to it, once that is closed.)
        isKept ||= copy && isThere && item.now !== undefined;
      }
      if (isKept) await drop(old);
      else await throwAway(old, originOf(part, path));
    }
    if (vanished.length && !isFinal) return false;
    await cleared(item);
    return true;
  }

  function look(folder: string, isFinal = false): Promise<void> {
    queue = queue.then(async () => {
      const entry = waiting.get(folder);
      if (!entry || isStopped) return;
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = null;
      await find(entry.item).catch((error: unknown) => {
        console.warn("[set-aside]", entry.item.folder, "is not found:", error);
      });
      const { item } = entry;
      try {
        // (It may have moved meanwhile, and was not all found.)
        if (!(await settle(item, isFinal)) || entry.item !== item) {
          later(entry);
          return;
        }
        waiting.delete(folder);
      } catch (error) {
        if (entry.item !== item) {
          later(entry);
          return;
        }
        waiting.delete(folder);
        options.failed?.(item, error);
      }
    });
    return queue;
  }
  function later(entry: Waiting): void {
    if (isStopped) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => void look(entry.key), waitMs);
  }
  async function stop(): Promise<void> {
    isStopped = true;
    for (const { timer } of waiting.values()) if (timer) clearTimeout(timer);
    await queue;
  }

  return {
    add(item) {
      if (isStopped || waiting.has(item.folder)) return;
      const { path, formerly = [], own = false, copy = false, madeAgoMs = Infinity } = item;
      if (!own && !copy && madeAgoMs >= JUST_MADE_MS)
        for (const at of [path, ...formerly]) users.add(at);
      if (!copy) deleted.add(path);
      const entry: Waiting = { key: item.folder, item, timer: null };
      waiting.set(item.folder, entry);
      if (!item.copy) later(entry);
    },
    whole(path) {
      cut.delete(path);
      for (const { key, item } of waiting.values())
        if (!item.copy && [item.path, ...(item.formerly ?? [])].includes(path))
          void look(key, true);
    },
    cutShort(path) {
      cut.add(path);
    },
    closed(folder, path) {
      const entry = waiting.get(folder);
      if (!entry?.item.copy) return;
      entry.item = { ...entry.item, now: path };
      void look(folder);
    },
    moved,
    async over() {
      for (const folder of waiting.keys()) await look(folder, true);
      // (One that comes once it is stopped is not taken.)
      const isAll = !isStopped && waiting.size === 0;
      await stop();
      return isAll;
    },
    stop,
  };
}
