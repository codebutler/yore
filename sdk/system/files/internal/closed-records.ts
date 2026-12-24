// The records a service keeps as files, closed to programs that did not come
// with Yore, where the files are Yore's own (a browser).
//
// A synced folder's record holds its key. The Sync service asks before it gives
// a program an invite, which is that key; the file must not be a way round the
// question. Yore itself, its services and its apps read and write the records
// as before. (Where the files are the computer's own, kept-files.ts judges.)
//
// A browser forgets which program works once its work has waited. Work of
// nobody's is refused too then, once a program from elsewhere has run: it may
// be that program's, by way of a service. Those that keep the records say that
// they are at work (`byDesktop`).
//
// Nothing on the way to a file here is a link the file system follows, so a
// path says by itself where it leads. An alias is a file that names another,
// and who follows it may be the desktop: none is made that leads to a record.
import { YoreError } from "../../../std/errors.ts";
import { caller, strangersRan } from "../../program/internal/calling.ts";
import { cameWithYore } from "../../program/internal/program.ts";
import type { FileSystemHost } from "./files-binding.ts";
import { wasLeftOver } from "./leftovers.ts";
import type { AppVfs } from "./vfs-instance.ts";

/** What services keep in the app data that no program may open: the keys of the
 *  synced folders, and what the user is logged in to in Surf's own engine. */
export const SERVICE_RECORDS: readonly string[] = ["sync", "gecko/Profile"];

export const notOpen = (path: string) =>
  new YoreError(`EACCES: ${path} is Yore's own, and not open to programs`, "EACCES");

/** What an operation uses: the item at a path or with an id, `whole` with all
 *  that is in it, the place an item gets by a new `name` or `parentId`, or an
 *  item of the Trash that goes back to where it came from. */
type Use =
  | { readonly path: string; readonly whole?: boolean }
  | { readonly id: string; readonly whole?: boolean }
  | { readonly place: { readonly path: string } | { readonly id: string }; readonly to: Placed }
  | { readonly thrown: string };
interface Placed {
  readonly name?: unknown;
  readonly parentId?: unknown;
}

type Operations = Required<AppVfs>;
/** `free`: it says nothing of what is in a file, and changes none. */
type Rule<Args extends unknown[]> = "free" | ((...args: Args) => readonly Use[]);

const text = (value: unknown): value is string => typeof value === "string" && value !== "";

/** What a record that is written leads to, or is moved to. One that changes what
 *  the item is, or where it came from, changes that for all that is in it. */
function written(at: { path: string } | { id: string }, record: object): Use[] {
  const { type, target, originalPath, name, parentId } = record as Placed & {
    readonly type?: unknown;
    readonly target?: unknown;
    readonly originalPath?: unknown;
  };
  return [
    { ...at, whole: type !== undefined || originalPath !== undefined },
    ...(text(target) ? [{ path: target, whole: true }] : []),
    ...(text(originalPath) ? [{ path: originalPath, whole: true }] : []),
    ...(text(name) || text(parentId) ? [{ place: at, to: { name, parentId } }] : []),
  ];
}
const atPath = (path: string) => [{ path }];
const withId = (id: string) => [{ id }];
/** What is written at a path takes the place of all that is there. */
const inPlace = (path: string) => [{ path, whole: true }];
const moved = (from: string, to: string) => [
  { path: from, whole: true },
  { path: to, whole: true },
];

/** Every operation, so that a new one does not compile until it is judged. */
const RULES: { readonly [Name in keyof Operations]: Rule<Parameters<Operations[Name]>> } = {
  list: atPath,
  read: atPath,
  readBlob: atPath,
  readText: atPath,
  readTexts: (paths) => paths.map((path) => ({ path })),
  readURL: atPath,
  readFork: atPath,
  readHead: atPath,
  openReadSource: atPath,
  thumbnail: atPath,
  readById: withId,
  write: (path, record) => [...inPlace(path), ...written({ path }, record)],
  writeText: inPlace,
  writeBlob: inPlace,
  openWrite: inPlace,
  mkdir: (path, init) => written({ path }, init ?? {}),
  mkAlias: (path, target, extra) => [
    ...inPlace(path),
    ...written({ path }, extra ?? {}),
    { path: target, whole: true },
  ],
  patch: (path, partial) => written({ path }, partial),
  writeById: (id, record) => [{ id, whole: true }, ...written({ id }, record)],
  patchById: (id, partial) => written({ id }, partial),
  move: moved,
  rename: moved,
  renameById: (id, to = {}) => [
    { id, whole: true },
    { place: { id }, to },
  ],
  copy: moved,
  remove: inPlace,
  removeById: (id) => [{ id, whole: true }],
  moveToTrash: inPlace,
  restoreFromTrash: (path) => [{ thrown: path }],
  listVersions: atPath,
  listVersionsById: withId,
  readVersionById: withId,
  restoreVersionById: withId,
  deleteVersionById: withId,
  clearVersionsById: withId,
  // The records' too.
  clearAllVersions: () => inPlace("/"),
  trashLeftovers: () => inPlace("/"),
  deleteLeftovers: () => inPlace("/"),
  restoreGoneFile: (id, path) => [{ id, whole: true }, ...inPlace(path)],
  checkpoint: atPath,
  checkpointById: withId,
  labelVersion: atPath,
  labelVersionById: withId,
  listSessions: atPath,
  listSessionsById: withId,
  beginSession: atPath,
  beginSessionById: withId,
  // What they answer is shown without what is in it (`shown`).
  stat: "free",
  statById: "free",
  resolveAlias: "free",
  exists: "free",
  pathFor: "free",
  uniqueName: "free",
  watch: "free",
  emptyTrash: "free",
  isElsewhere: "free",
  isUserReadOnly: "free",
  isWritablePath: "free",
  isSharedPath: "free",
  isEjectable: "free",
  listMounts: "free",
  unmount: "free",
  storageQuotaShortfall: "free",
  historyUsage: "free",
  leftovers: "free",
  folder: "free",
  appDataFolder: "free",
  appDataRoot: "free",
};

/** Those whose answer is an item, or items, as they are kept: a small file's
 *  text is one of its fields. */
const ANSWERS_ITEMS: ReadonlySet<string> = new Set(["stat", "statById", "resolveAlias", "list"]);
const SHOWN = [
  "id",
  "parentId",
  "type",
  "name",
  "path",
  "icon",
  "size",
  "createdAt",
  "modifiedAt",
  "hidden",
  "writable",
  "originalPath",
] as const;

/** One spelling of a path, whatever its case, its Unicode form and its dots. */
function folded(path: string): string {
  const parts: string[] = [];
  for (const part of path.normalize("NFC").toLowerCase().split("/"))
    if (part === "..") parts.pop();
    else if (part !== "" && part !== ".") parts.push(part);
  return `/${parts.join("/")}`;
}
/** Whether `path` is `folder` or in it (both folded). */
const within = (folder: string, path: string) =>
  path === folder || path.startsWith(folder === "/" ? "/" : `${folder}/`);
const dirname = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";

/** Whether the work under way may be done for a program that did not come with
 *  Yore. */
function forStranger(): boolean {
  const who = caller();
  return who === undefined ? strangersRan() : who !== null && !cameWithYore(who);
}

const recordsOf = (files: Pick<AppVfs, "appDataFolder">): string[] =>
  SERVICE_RECORDS.map((record) => {
    const [id = "", ...inside] = record.split("/");
    return folded([files.appDataFolder(id), ...inside].join("/"));
  });

/** `host`, with the services' records closed to every program that did not come
 *  with Yore. */
export function closeRecords(host: FileSystemHost): FileSystemHost {
  // The computer's own files are judged by the real place (kept-files.ts).
  if (host.realPath) return host;

  /** Whether the place `at` (folded) is a record or, `whole`, has one in it. */
  const isClosed = (at: string, whole: boolean) =>
    recordsOf(host).some((record) => within(record, at) || (whole && within(at, record)));
  /** What is in the Trash is judged by where it came from. Of what was left over
   *  nobody knows that: it is closed until the user takes it out. */
  async function closed(path: string, whole: boolean): Promise<boolean> {
    const at = folded(path);
    if (isClosed(at, whole)) return true;
    const trash = folded(host.folder("trash"));
    if (!within(trash, at)) return false;
    const items = await host.list(host.folder("trash"), { hidden: true });
    return items.some((item) => {
      const { path: itemPath, originalPath } = item as {
        readonly path?: unknown;
        readonly originalPath?: unknown;
      };
      if (!text(itemPath)) return false;
      const itemAt = folded(itemPath);
      if (wasLeftOver(item) && (within(itemAt, at) || (whole && at === trash))) return true;
      if (!text(originalPath)) return false;
      if (within(itemAt, at))
        return isClosed(folded(originalPath) + at.slice(itemAt.length), whole);
      // The whole Trash: any item in it.
      return whole && at === trash && isClosed(folded(originalPath), true);
    });
  }

  /** Where the item with `id` is. One that is there and is nowhere (its folder
   *  was deleted round it) may be a record; null when there is none. */
  async function pathOf(id: string): Promise<string | null> {
    const path = await host.pathFor(id);
    if (path !== null) return path;
    // The file system has no words for an item that is nowhere, and throws.
    const there = await host.statById(id).then(
      (item) => item !== null,
      () => true,
    );
    if (there) throw notOpen(id);
    return null;
  }

  async function judge(use: Use): Promise<void> {
    if ("thrown" in use) {
      const { thrown } = use;
      if (dirname(folded(thrown)) !== folded(host.folder("trash")))
        throw new YoreError(`EINVAL: ${thrown} is not in the Trash`, "EINVAL");
      // Where it came from is where it goes.
      if (await closed(thrown, true)) throw notOpen(thrown);
      return;
    }
    if ("place" in use) {
      const { place, to } = use;
      const path = "path" in place ? place.path : await pathOf(place.id);
      const folder = text(to.parentId) ? await pathOf(to.parentId) : path && dirname(path);
      if (path === null || folder === null) return;
      const name = text(to.name) ? to.name : path.slice(path.lastIndexOf("/") + 1);
      const next = `${folder}/${name}`;
      if (isClosed(folded(next), true)) throw notOpen(next);
      return;
    }
    const path = "path" in use ? use.path : await pathOf(use.id);
    if (path !== null && (await closed(path, use.whole === true))) throw notOpen(path);
  }

  const shownItem = async <Item>(item: Item): Promise<Item> => {
    if (item === null || item === undefined) return item;
    const { path } = item as { readonly path?: unknown };
    if (text(path) && !(await closed(path, false))) return item;
    const entry = item as Record<string, unknown>;
    return Object.fromEntries(
      SHOWN.filter((field) => entry[field] !== undefined).map((field) => [field, entry[field]]),
    ) as Item;
  };
  const shown = (answer: unknown): Promise<unknown> =>
    Array.isArray(answer) ? Promise.all(answer.map(shownItem)) : shownItem(answer);

  type Operation = (...args: unknown[]) => unknown;
  function judged(name: string, operation: Operation, rule: Rule<unknown[]>): Operation {
    const answersItems = ANSWERS_ITEMS.has(name);
    if (rule === "free" && !answersItems) return operation;
    return (...args) => {
      // Asked now: a browser cannot tell once the work has waited.
      if (!forStranger()) return operation(...args);
      return (async () => {
        if (rule !== "free") for (const use of rule(...args)) await judge(use);
        const answer = await operation(...args);
        return answersItems ? shown(answer) : answer;
      })();
    };
  }

  const mayOpen = async (path: string) => {
    if (forStranger()) await judge({ path });
    await host.mayOpen?.(path);
  };
  // Whoever asks, as for the computer's own files.
  const mayGive = async (path: string) => {
    await judge({ path, whole: true });
    await host.mayGive?.(path);
  };
  const made = new Map<string, { readonly from: unknown; readonly use: unknown }>();
  const get = (name: string | symbol): unknown => {
    if (name === "mayOpen") return mayOpen;
    if (name === "mayGive") return mayGive;
    const value: unknown = Reflect.get(host, name);
    if (typeof name !== "string" || typeof value !== "function" || !Object.hasOwn(RULES, name))
      return value;
    const known = made.get(name);
    if (known?.from === value) return known.use;
    const rule = RULES[name as keyof Operations] as Rule<unknown[]>;
    const use = judged(name, value.bind(host) as Operation, rule);
    made.set(name, { from: value, use });
    return use;
  };
  // (An app's worker has a host that is asked for each name, and lists none.)
  return new Proxy({} as FileSystemHost, {
    get: (_target, name) => get(name),
    has: (_target, name) => Reflect.has(host, name),
    ownKeys: () => Reflect.ownKeys(host),
    getOwnPropertyDescriptor: (_target, name) =>
      Object.hasOwn(host, name)
        ? { configurable: true, enumerable: true, writable: false, value: get(name) }
        : undefined,
  });
}
