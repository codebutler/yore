// File-management policy shared by desktop icons and every Filer view.
import { boundFileSystem, listForView } from "../../sdk/system/files/internal/files-binding.ts";
import { confirmDialog, progressDialog, type DialogParent } from "../../sdk/system/dialog.ts";
import { errorText } from "../../sdk/std/errors.ts";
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

/** Runs a copy or a move, with a window that says so once it takes its time.
 *  Nothing can stop one yet: the window's button only hides it. */
export async function showWork<T>(
  says: { readonly title: string; readonly message: string },
  work: () => Promise<T>,
  quietMs = QUIET_MS,
): Promise<T> {
  let close = () => {};
  const timer = setTimeout(() => {
    const shown = progressDialog({ ...says, cancelLabel: "Hide" });
    close = () => {
      shown.close();
    };
  }, quietMs);
  try {
    return await work();
  } finally {
    clearTimeout(timer);
    close();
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
      const basename = path.slice(path.lastIndexOf("/") + 1);
      const dot = entry.type === "folder" ? -1 : basename.lastIndexOf(".");
      const base =
        dot > 0 ? `${basename.slice(0, dot)} copy${basename.slice(dot)}` : `${basename} copy`;
      const name = await files.uniqueName(parent, base);
      const staging = `${parent === "/" ? "" : parent}/.duplicate-${crypto.randomUUID()}`;
      const says = { title: "Duplicate", message: `Copying “${basename}”…` };
      const copy = await showWork(says, () => files.copy(path, staging));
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
      { parent, title: "Empty Trash", okLabel: "Empty Trash", destructive: true },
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
