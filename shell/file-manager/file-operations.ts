// File-management policy shared by desktop icons and every Filer view.
import { boundFileSystem, listForView } from "../../sdk/system/files/internal/files-binding.ts";
import { confirmDialog, progressDialog, type DialogParent } from "../../sdk/system/dialog.ts";
import type { CopyWatch } from "../../sdk/platform/copy-steps.ts";
import { errorText, YoreError } from "../../sdk/std/errors.ts";
import { notify } from "../../sdk/system/notify.ts";
import type { FileEntry } from "../../sdk/system/files.ts";
import type { AppVfs } from "../../sdk/system/files/internal/vfs-instance.ts";

const AWAY = "The other computer isn’t responding. Try again when it is back.";
const REFUSED = "You don’t have permission.";
/** What the system's own errors say to a user. */
const SYSTEM_ERRORS: ReadonlyMap<string, string> = new Map([
  ["EHOSTUNREACH", AWAY],
  ["ENETUNREACH", AWAY],
  ["ETIMEDOUT", AWAY],
  ["ENOTCONN", AWAY],
  ["EACCES", REFUSED],
  ["EPERM", REFUSED],
  ["ENOSPC", "The disk is full. Make room, then try again."],
  ["ENOENT", "It is no longer there."],
  ["EROFS", "It is read-only."],
  ["EIO", "It couldn’t be read or written. Try again."],
  ["EEXIST", "Another item has this name."],
]);

/** What to say of a file operation that failed. An error with words of its own
 *  keeps them ("EIO: i/o error, read" has none). */
export function failureText(error: unknown): string {
  const text = errorText(error);
  return SYSTEM_ERRORS.get(/^(E[A-Z0-9]+): /.exec(text)?.[1] ?? "") ?? text;
}

export async function reportFileOperation<T>(
  label: string,
  operation: () => Promise<T>,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    notify(`${label}: ${failureText(error)}`);
    throw error;
  }
}

/** How long a copy may take before the user sees that it runs. */
const QUIET_MS = 1000;
/** How often its window is brought up to date. */
const SHOW_MS = 100;

const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** What of a filesystem says how much there is to copy. */
type Sizes = Pick<AppVfs, "stat" | "list">;

/** Adds to `sizes` how many bytes each of `paths` holds, a folder with all that
 *  is in it. */
async function measure(
  files: Sizes,
  paths: readonly string[],
  sizes: Map<string, number>,
  signal: AbortSignal,
): Promise<void> {
  const bytesIn = async (entry: FileEntry | null): Promise<number> => {
    signal.throwIfAborted();
    // (A link is copied as one.)
    if (!entry || typeof entry.linkTarget === "string") return 0;
    if (entry.type !== "folder" || !entry.path) return entry.size ?? 0;
    let bytes = 0;
    for (const item of await files.list(entry.path, { hidden: true })) bytes += await bytesIn(item);
    return bytes;
  };
  for (const path of paths) sizes.set(path, await bytesIn(await files.stat(path)));
}

/** A copy or a move of some items, while it runs. */
export interface FileWork {
  /** Aborted once the user stops it. */
  readonly signal: AbortSignal;
  /** Goes on with the item at `path`. Answers what a copy or a move of it is
   *  given, to show how far it is and to be stopped. */
  begin(path: string, title: string): CopyWatch;
}

/** Whether `error` says only that the user stopped the copy. Tells the user of
 *  one that could not take back what it had made. */
export function isStopped(error: unknown, signal: AbortSignal): boolean {
  if (!signal.aborted) return false;
  if (error === signal.reason) return true;
  if (!(error instanceof YoreError) || error.code !== "ECANCELED") return false;
  notify(error.message);
  return true;
}

/** Runs a copy or a move of the items at `paths`. Once it takes its time a window
 *  shows the file it is at and how far all of it is, and Cancel stops it. Null
 *  when it was stopped. */
export async function showWork<T>(
  files: Sizes,
  paths: readonly string[],
  run: (work: FileWork) => Promise<T>,
  quietMs = QUIET_MS,
): Promise<T | null> {
  const stop = new AbortController();
  const over = new AbortController();
  const sizes = new Map<string, number>();
  let isMeasured = false;
  let [item, title, name, done] = [paths[0] ?? "", "Copying Files", basename(paths[0] ?? ""), 0];
  const sizeOf = (path: string) => sizes.get(path) ?? 0;
  const sum = (of: readonly string[]) => of.reduce((bytes, path) => bytes + sizeOf(path), 0);
  /** How far it is; null while that is not known. (With every byte copied it
   *  still waits for the disk or the server.) */
  const fraction = () => {
    const behind = sum(paths.slice(0, paths.indexOf(item)));
    const part = isMeasured ? (behind + Math.min(done, sizeOf(item))) / sum(paths) : 0;
    return part > 0 && part < 1 ? part : null;
  };
  const timer = setTimeout(() => {
    // (Whoever types elsewhere by now goes on typing there.)
    const says = {
      title,
      message: name,
      oneLine: true,
      opensInactive: true,
      signal: over.signal,
    };
    const shown = progressDialog(says, () => {
      stop.abort();
    });
    const show = setInterval(() => {
      shown.setMessage(name);
      shown.setProgress(fraction());
    }, SHOW_MS);
    over.signal.addEventListener("abort", () => {
      clearInterval(show);
    });
    measure(files, paths, sizes, over.signal).then(
      () => (isMeasured = true),
      // (Then the bar only moves.)
      () => {},
    );
  }, quietMs);
  try {
    return await run({
      signal: stop.signal,
      begin(path, now) {
        [item, title, name, done] = [path, now, basename(path), 0];
        return {
          signal: stop.signal,
          onProgress: (progress) => ({ name, done } = progress),
        };
      },
    });
  } catch (error) {
    if (isStopped(error, stop.signal)) return null;
    throw error;
  } finally {
    clearTimeout(timer);
    over.abort();
  }
}

function requireName(name: string): void {
  if (name.includes("/") || name.includes("\0")) throw new Error("A name can’t contain “/”.");
  if (!name.trim() || name === "." || name === "..") throw new Error("Choose another name.");
}

export async function renameFile(
  id: string,
  name: string,
  files: AppVfs = boundFileSystem(),
): Promise<void> {
  requireName(name);
  // Collision protection is checked inside the Home storage transaction.
  await files.renameById(id, { name, overwrite: false });
}

/** An item, as its folder lists it. */
export interface ListedItem {
  readonly id?: string | undefined;
  readonly path: string;
  /** Where a symbolic link leads. */
  readonly linkTarget?: unknown;
  /** The link's own id: `id` is that of what it leads to. */
  readonly linkId?: unknown;
}
const isLink = (linkTarget: unknown) => typeof linkTarget === "string";

/** Gives the item another name: of a symbolic link the link, and not what it
 *  leads to. */
export async function renameItem(
  item: ListedItem,
  name: string,
  files: AppVfs = boundFileSystem(),
): Promise<void> {
  const { path } = item;
  if (!isLink(item.linkTarget)) {
    await renameFile(item.id || path, name, files);
    return;
  }
  requireName(name);
  if ((await files.stat(path))?.linkId !== item.linkId)
    throw new Error("Another item has its place.");
  const to = path.slice(0, path.lastIndexOf("/") + 1) + name;
  if (to !== path) await files.move(path, to, { overwrite: false });
}

const duplicateQueues = new WeakMap<AppVfs, Promise<void>>();

export function duplicateFile(path: string, files: AppVfs = boundFileSystem()): Promise<void> {
  const previous = duplicateQueues.get(files) ?? Promise.resolve();
  const operation = previous
    .catch(() => {})
    .then(async () => {
      const entry = await files.stat(path);
      if (!entry) throw new Error(`“${path}” no longer exists.`);
      const parent = path.slice(0, path.lastIndexOf("/")) || "/";
      const old = basename(path);
      const dot = entry.type === "folder" ? -1 : old.lastIndexOf(".");
      const base = dot > 0 ? `${old.slice(0, dot)} copy${old.slice(dot)}` : `${old} copy`;
      const name = await files.uniqueName(parent, base);
      const staging = `${parent === "/" ? "" : parent}/.duplicate-${crypto.randomUUID()}`;
      const copy = await showWork(files, [path], (work) =>
        files.copy(path, staging, work.begin(path, "Copying Files")),
      );
      if (!copy) return;
      try {
        const id = copy.id;
        if (id === undefined) throw new Error("Duplicated staging entry has no file id");
        await renameItem({ ...copy, path: staging }, name, files);
      } catch (error) {
        try {
          const id = copy.id;
          if (id === undefined) throw new Error("Duplicated staging entry lost its file id");
          const isThere = isLink(copy["linkTarget"])
            ? (await files.stat(staging))?.linkId === copy["linkId"]
            : (await files.pathFor(id)) === staging;
          if (isThere) await files.remove(staging);
        } catch (cleanup) {
          throw new AggregateError([error, cleanup], "Duplicate publication and cleanup failed");
        }
        throw error;
      }
    });
  duplicateQueues.set(files, operation);
  void operation
    .finally(() => {
      if (duplicateQueues.get(files) === operation) duplicateQueues.delete(files);
    })
    .catch(() => {});
  return operation;
}

/** At most three names, and how many more: “a”, “b” and 2 other items. */
function named(names: readonly string[]): string {
  const shown = names.slice(0, names.length > 3 ? 2 : 3).map((name) => `“${name}”`);
  const more = names.length - shown.length;
  if (more) shown.push(`${String(more)} other items`);
  const last = shown.pop() ?? "";
  return shown.length ? `${shown.join(", ")} and ${last}` : last;
}

export async function confirmEmptyTrash(parent: DialogParent = null): Promise<void> {
  const files = boundFileSystem();
  const trash = files.folder("trash");
  const items = await reportFileOperation("Couldn’t read Trash", () => listForView(trash));
  if (!items.length) return;
  if (
    !(await confirmDialog(
      `Delete ${String(items.length)} item${items.length === 1 ? "" : "s"} for good? This can’t be undone.`,
      { parent, title: "Empty Trash", okLabel: "Empty Trash" },
    ))
  )
    return;
  // Delete only the very items this confirmation showed. One that was restored
  // while it was open stays where it is, and another that has its name by now
  // stays too: `remove` takes the item with this id, or none.
  await reportFileOperation("Couldn’t empty Trash", async () => {
    const inTrash = async () =>
      new Map((await listForView(trash)).map((entry) => [String(entry.path), entry]));
    /** Where the item is among `entries`, by another name too. */
    const itIn = (entries: ReadonlyMap<string, FileEntry>, item: FileEntry) => {
      // (A link has one of its own: its id is that of what it leads to.)
      const isIt = (now: FileEntry | undefined) =>
        now?.linkId === item.linkId && (Boolean(item.linkId) || now?.id === item.id);
      const there = entries.get(String(item.path));
      return isIt(there) ? there : [...entries.values()].find(isIt);
    };
    const before = await inTrash();
    for (const item of items) {
      const now = itIn(before, item);
      // (One that still does not answer would hold up all the others.)
      if (!now || now.isLate) continue;
      const id = now.linkTarget ? now.linkId : now.id;
      if (typeof id !== "string") continue;
      await files.remove(String(now.path), { id }).catch((error: unknown) => {
        console.warn("[trash] could not delete", now.path, error);
      });
    }
    const after = await inTrash();
    // Of a late one, then or now, nobody can say that it is another.
    const stayed = items.filter((item) => {
      const there = after.get(String(item.path));
      return itIn(after, item) ?? (item.isLate ? there : there?.isLate);
    });
    if (stayed.length)
      notify(`Couldn’t delete ${named(stayed.map((item) => String(item.name)))} from the Trash.`);
  });
}
