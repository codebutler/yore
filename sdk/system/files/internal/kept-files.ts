// What a program may not reach, or is asked about, on a computer of its own.
//
// There one file system leads to the computer's real files
// (real-file-system.ts), for Yore's apps and for a stranger's script alike.
// Two kinds of file there are more than their bytes:
//
// - Yore's own: the settings with every switch that lets somebody in, the
//   identity's private key, the answers the user gave to permission questions,
//   the services' records, the kept versions of the user's files. A program
//   that could write or read them would need none of the questions the services
//   ask. No one reaches them as files, whoever asks; Yore opens them itself,
//   and not through here.
// - The records a service keeps as files of the app data (the keys of the
//   synced folders): the service reads and writes them through here, a program
//   does not, whoever wrote it.
// - The hidden ones at the top of the home folder (the Mac's Library is the
//   same): they start programs when the user logs in, and hold the keys and
//   passwords of other programs. A program that did not come with Yore is asked
//   once whether it may open them, for reading as for writing. A file the user
//   picks in a dialog is not asked about.
//
// What the user threw away is to a program what it was before, where the Trash
// says where that was (Linux; not the Mac).
//
// A path is judged by the real place it leads to, not by how it is spelled.
// Listing the folder they are in may still show that they are there.
//
// Judging a path and using it are two steps, and a program can do other work
// between them. So an operation runs on the place that was judged, and while
// it runs nothing else done through the same file system may move, copy or
// link an item there, or a folder around it. Another program is not held back
// by that, so the operation reaches the place through the folder it is in,
// which stays open from the look on (`RealFileOperations.within`).
//
// That a path led to an item a moment ago says nothing either: by the time it
// is judged another program may have put a link in the way, and a save would
// go into the file of that name where the link leads. So who is to change an
// item says which one was seen (`was`), and another at its place is refused.
import { YoreError } from "../../../std/errors.ts";
import { lettingGo, type CopyWatch } from "../../../platform/copy-steps.ts";
import type {
  IsContent,
  RealFileOperations,
  RealMoving,
  RealFileSource,
  RealStat,
  RealWritten,
  RealCopies,
} from "../../../platform/real-files.ts";
import { caller } from "../../program/internal/calling.ts";
import type { Program } from "../../program/internal/program.ts";
import { checkProgramMay } from "../../scripting/internal/permissions.ts";
import { notOpen } from "./closed-records.ts";

/** Two spellings of one name (a volume may not tell case, nor how an accent
 *  is written) as one text. */
const folded = (path: string): string => path.normalize("NFC").toLowerCase();

/** Whether the folder `folder` is `place` or has it in it (both folded). */
const holds = (folder: string, place: string): boolean =>
  place === folder || place.startsWith(folder.endsWith("/") ? folder : `${folder}/`);

/** The places a file system judges by, each a real one. */
export interface KeptPlaces {
  /** The user's home folder. */
  readonly home: string;
  /** The folder of the apps' data folders, open but for what Yore keeps
   *  beside those: its databases, the settings of each app (`Profiles`) and
   *  the versions of the user's files (`History`). */
  readonly appDataRoot: string;
  /** Other folders of Yore's own. */
  readonly yore: readonly string[];
  /** Folders asked about like the hidden ones, wherever they are. */
  readonly asked?: readonly string[];
  /** Folders in any of these that hold only the user's own files. */
  readonly open?: readonly string[];
  /** The services' records in the app data. */
  readonly records?: readonly string[];
  /** The Trash folder. */
  readonly trash?: string;
}

/** What `keepYoreFiles` is given: the places as the host names them. */
interface Given extends Omit<KeptPlaces, "home"> {
  /** Where the item at this real path in the Trash folder was; null when that
   *  is not known. */
  readonly cameFrom?: (trashed: string) => Promise<string | null>;
  /** Whether another computer has what is at this real place. */
  readonly isShared?: ((place: string) => boolean) | undefined;
}

type PlaceKind = "kept" | "records" | "hidden";

/** What `place` is to a program: `kept`, Yore's own (or in it), `records`, a
 *  service's, `hidden`, one it is asked about, and null, any other. */
export function placeKind(places: KeptPlaces, place: string): PlaceKind | null {
  const at = folded(place);
  const root = folded(places.appDataRoot);
  if (at !== root && holds(root, at)) {
    const first = at.slice(root.length + 1).split("/", 1)[0] ?? "";
    if (first === "profiles" || first === "history" || first.includes(".sqlite3")) return "kept";
    const isIn = (folder: string) => holds(folded(folder), at);
    if (places.records?.some(isIn)) return "records";
    // Said of a folder in here by name; one around all of it says nothing of it.
    const said = places.asked?.filter((folder) => holds(root, folded(folder)));
    return said?.some(isIn) ? "hidden" : null;
  }
  if (at === root || places.open?.some((folder) => holds(folded(folder), at))) return null;
  if (places.yore.some((folder) => holds(folded(folder), at))) return "kept";
  // A process of the user's, seen as files: its memory, what it was started
  // with, and its own way to every file it has open.
  if (/^\/proc\/\d+(\/|$)/.test(at)) return "kept";
  if (places.asked?.some((folder) => holds(folded(folder), at))) return "hidden";
  const home = folded(places.home);
  if (at === home || !holds(home, at)) return null;
  const top = at.slice(home.length + 1).split("/", 1)[0] ?? "";
  // The top folder Yore's own data is in is where every program has its own.
  return top.startsWith(".") || holds(`${home}/${top}`, root) ? "hidden" : null;
}

/** What the folder `place` is or has in it, somewhere: the most closed of it. */
export function placeHolds(places: KeptPlaces, place: string): PlaceKind | null {
  const at = folded(place);
  const inside = (folder: string) => holds(at, folded(folder));
  if ([places.appDataRoot, "/proc", ...places.yore].some(inside)) return "kept";
  if (places.records?.some(inside)) return "records";
  return inside(places.home) || places.asked?.some(inside) ? "hidden" : null;
}

/** An item an operation uses. */
interface Use {
  readonly path: string;
  /** `open`: what is at the path, a link followed; `whole`: that with all that
   *  is in it. `itself`: the item at the path with all that is in it, a link
   *  not followed. `new`: an item gets this name. */
  readonly as: "open" | "whole" | "itself" | "new";
  /** The path may lead to another item afterwards: nobody else uses the place
   *  meanwhile. */
  readonly alone?: boolean;
  /** The operation makes the folders around it that are missing. */
  readonly makes?: boolean;
  /** It is judged, and the operation does not work on it. */
  readonly judged?: boolean;
  /** The item that was seen there (`null`: there was none): the operation is
   *  not done to another. A link that is not followed is itself. */
  readonly was?: SeenItem | null | undefined;
  /** The folder that was seen around it, for an item that is new there. */
  readonly into?: SeenItem | null | undefined;
  /** `was` has to be as it was seen, too: a file's size and its time. */
  readonly unchanged?: boolean | undefined;
}

/** What tells an item from another. Where another computer has it, it may have
 *  another number at each look: there its volume, its size and its time do.
 *  (Those of a folder change with what is in it: it goes by its number.) */
export type SeenItem = Pick<RealStat, "device" | "inode" | "createdAt"> &
  Partial<Pick<RealStat, "kind" | "size" | "modifiedAt">> & {
    /** It is known by its number, on another computer too. */
    readonly exact?: boolean;
  };

/** What the path of `stat` leads to: nothing, where it is a link that cannot be
 *  followed. */
export const ledTo = (stat: RealStat | null): RealStat | null => (stat?.link?.broken ? null : stat);

/** Another item is at `path` than the one an operation is for. */
export const anotherItem = (path: string) =>
  new YoreError(`EBUSY: ${path} is another item by now`, "EBUSY");

/** What was copied, while nobody else uses the places. The ways there lead
 *  through the open folders, wherever those have moved by now. */
export interface CopiesHeld {
  readonly from: string;
  readonly to: string;
  readonly copies: RealCopies;
  /** Gives an item in there an attribute. */
  setAttribute(at: string, name: string, value: Uint8Array): Promise<void>;
}

/** The operations, those that change an item for one that was seen. */
export interface KeptOperations extends Omit<
  RealFileOperations,
  | "attributes"
  | "list"
  | "read"
  | "write"
  | "append"
  | "truncate"
  | "writeAt"
  | "sync"
  | "mkdir"
  | "move"
  | "copy"
  | "remove"
> {
  readonly attributes?: Omit<NonNullable<RealFileOperations["attributes"]>, "set" | "remove"> & {
    set(path: string, name: string, value: Uint8Array, was?: SeenItem | null): Promise<void>;
    remove(path: string, name: string, was?: SeenItem | null): Promise<void>;
  };
  list(path: string, was?: SeenItem | null): ReturnType<RealFileOperations["list"]>;
  read(path: string, was?: SeenItem | null): Promise<Uint8Array>;
  /** `into`: the folder that was seen, for a new file. With `unchanged` it is
   *  looked at again when the bytes take the place of `was`. */
  write(
    path: string,
    bytes: Uint8Array | RealFileSource,
    how?: Pick<Use, "was" | "into" | "unchanged"> & {
      readonly holds?: (stat: RealStat) => boolean;
      /** See `RealFileOperations.write`; asked with `unchanged`. */
      readonly isOld?: IsContent | undefined;
    },
  ): Promise<RealWritten>;
  append(path: string, bytes: Uint8Array, seen?: Pick<Use, "was" | "into">): Promise<RealStat>;
  truncate?(path: string, length: number, was?: SeenItem | null): Promise<RealStat>;
  writeAt?(
    path: string,
    offset: number,
    bytes: Uint8Array,
    was?: SeenItem | null,
  ): Promise<RealStat>;
  sync?(path: string, was?: SeenItem | null): Promise<void>;
  mkdir(path: string, recursive: boolean, into?: SeenItem | null): Promise<void>;
  /** `was` moves into the folder `into`, with `overwrite` over the item
   *  `replaces`. Resolves with what the item is there, and with the copies when
   *  it had to be copied. `begun` is called once it is certain what moves. */
  move(
    from: string,
    to: string,
    options?: Parameters<RealFileOperations["move"]>[2],
    seen?: Pick<Use, "was" | "into" | "unchanged"> & {
      readonly replaces?: SeenItem | null;
      readonly begun?: (() => void) | undefined;
    },
  ): Promise<{ readonly stat: RealStat; readonly copies: RealCopies }>;
  /** Copies `was` into the folder `into`; resolves with the copy, and all of
   *  them, once `copied` is done with them. */
  copy(
    from: string,
    to: string,
    seen?: Pick<Use, "was" | "into"> & {
      readonly copied?: ((held: CopiesHeld) => Promise<void>) | undefined;
    },
    watch?: CopyWatch,
  ): Promise<{ readonly stat: RealStat; readonly copies: RealCopies }>;
  remove(path: string, was?: SeenItem | null): Promise<void>;
}

/** A place in use. */
interface Held {
  /** Folded. */
  readonly at: string;
  readonly alone: boolean;
  /** With all that is in it (`itself`). */
  readonly whole: boolean;
}

/** The places in use by an operation that runs. */
interface Holding {
  readonly places: readonly Held[];
  readonly done: Promise<void>;
}

/** Whether `other` has to wait for `one`, which has its place alone: it is at
 *  that place or in it, or takes a whole folder that it is in. A folder round
 *  it stays usable, however long a copy into it takes. */
const hinders = (one: Held, other: Held): boolean =>
  one.alone && (holds(one.at, other.at) || (other.whole && holds(other.at, one.at)));

export interface KeptFiles {
  /** The operations, refusing what would reach what Yore keeps, and asking
   *  before a program reaches what is hidden. */
  readonly ops: KeptOperations;
  /** The same for the file system's own looks about, which are nobody's: they
   *  ask nothing, and tell no program what they found. */
  readonly look: KeptOperations;
  /** Whether what is at `path` may be reached now: rejects when it may not. */
  open(path: string): Promise<void>;
  /** The same of all that is at and in `path`, before a whole folder is
   *  removed. */
  whole(path: string): Promise<void>;
  /** The same before the folder at `path` leaves the computer with all that is
   *  in it, shared or synced: nothing of Yore's own goes, whoever asks. */
  give(path: string): Promise<void>;
  /** Runs `take`, which moves the item at `path` away: `place` is its real
   *  one, and `at` leads there through the open folder it is in. */
  taking<T>(
    path: string,
    take: (at: string, place: string) => Promise<T>,
    was?: SeenItem,
    unchanged?: boolean,
  ): Promise<T>;
  /** For who moves the item `was` by other ways than the operations; `moved`
   *  hears what it is in its new place. */
  readonly moving: (was: SeenItem, moved: (stat: RealStat) => void) => RealMoving;
  /** The user picked `paths` for `program`: these are not asked about. A
   *  hidden folder counts with all that is in it; who picks the home folder
   *  has not picked what is hidden there. */
  picked(program: Program, paths: readonly string[]): Promise<void>;
}

/** What of the operations is passed on as it is: it says that an item is there
 *  and where it is, and nothing of what is in it. */
type Untouched =
  | "within"
  | "stat"
  | "space"
  | "realPath"
  | "placeOf"
  | "pathOfInode"
  | "pathNeedsHold"
  | "homeDirectory"
  | "watch";
/** Every other one, optional ones too: a new operation does not compile until
 *  it is judged below, or named above. */
type Judged = {
  [Name in Exclude<keyof RealFileOperations, Untouched>]: KeptOperations[Name];
};

/** Whether `found` is the item `was` (none: neither is), and, `unchanged`, a
 *  file as it was seen. */
export const isSeen = (
  found: SeenItem | null,
  was: SeenItem | null,
  shared: boolean,
  unchanged = false,
): boolean => {
  if (!found || !was) return found === was;
  if (found.device !== was.device) return false;
  const isAsBefore =
    found.kind === was.kind &&
    (was.kind !== "file" || (found.size === was.size && found.modifiedAt === was.modifiedAt));
  if (unchanged && !isAsBefore) return false;
  return (
    (found.inode === was.inode && found.createdAt === was.createdAt) ||
    // (Of a link itself only its number is known.)
    (shared &&
      was.exact !== true &&
      was.kind === "file" &&
      found.kind === "file" &&
      found.size === was.size &&
      found.modifiedAt === was.modifiedAt)
  );
};

const PLACES_MS = 1000;

const dirname = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
/** The name of `path`, in `folder`. */
const inFolder = (folder: string, path: string) =>
  `${folder === "/" ? "" : folder}${path.slice(path.lastIndexOf("/"))}`;

export function keepYoreFiles(ops: RealFileOperations, given: Given): KeptFiles {
  /** Where the folders really are: they may be links, or be made later. Looked
   *  up anew after a while, and after an item got another name through here;
   *  not for each of a folder's files. */
  let known: { readonly until: number; readonly places: Promise<KeptPlaces> } | null = null;
  const places = (): Promise<KeptPlaces> => {
    const now = performance.now();
    if (!known || now > known.until) known = { until: now + PLACES_MS, places: look() };
    return known.places;
  };
  const look = async (): Promise<KeptPlaces> => {
    const real = (folders: readonly string[] = []) =>
      Promise.all(folders.map((folder) => ops.placeOf(folder)));
    const [home, appDataRoot, yore, asked, open, records, [trash]] = await Promise.all([
      ops.placeOf(ops.homeDirectory()),
      ops.placeOf(given.appDataRoot),
      real(given.yore),
      real(given.asked),
      real(given.open),
      real(given.records),
      real(given.trash === undefined ? [] : [given.trash]),
    ]);
    return { home, appDataRoot, yore, asked, open, records, trash };
  };
  const chosen = new WeakMap<Program, Set<string>>();

  /** The real places of `use`, the one to work on first. */
  async function placesOf({ path, as }: Use): Promise<readonly [string, ...string[]]> {
    const leads = await ops.placeOf(path, as === "itself");
    // By the name that is given (`placeOf` gives the one that is stored).
    return as === "new" ? [inFolder(await ops.placeOf(dirname(path)), path), leads] : [leads];
  }

  /** What `place`, `whole` with all that is in it, was before the user threw it
   *  away; null when it is not in the Trash, or that is not known. */
  async function wasBefore(
    all: KeptPlaces,
    place: string,
    whole: boolean,
  ): Promise<PlaceKind | null> {
    const { trash } = all;
    if (trash === undefined || !given.cameFrom || !holds(trash, place)) return null;
    if (place === trash) {
      if (!whole) return null;
      let most: PlaceKind | null = null;
      for (const { name } of await ops.names(trash)) {
        const kind = await wasBefore(all, `${trash}/${name}`, true);
        if (kind !== null && kind !== "hidden") return kind;
        most ??= kind;
      }
      return most;
    }
    const [item = "", ...inside] = place.slice(trash.length + 1).split("/");
    const from = await given.cameFrom(`${trash}/${item}`);
    if (from === null) return null;
    // By its real place, like every other: who wrote the record may have come
    // through a link to the home folder.
    const at = [await ops.placeOf(from, true), ...inside].join("/");
    return placeKind(all, at) ?? (whole ? placeHolds(all, at) : null);
  }

  /** Refuses the places of `use` that are closed to `program`, and asks about
   *  the hidden ones. */
  async function admit(
    { path, as }: Use,
    found: readonly string[],
    program: Program | null | undefined,
    give = false,
  ): Promise<void> {
    const all = await places();
    for (const place of found) {
      // A hidden folder may have Yore's own in it: the more closed counts.
      const whole = as === "itself" || as === "whole";
      const kinds = [
        placeKind(all, place),
        whole ? placeHolds(all, place) : null,
        // The desktop may take out, or delete, whatever is there.
        program === null && !give ? null : await wasBefore(all, place, whole),
      ];
      if (kinds.includes("kept") || (kinds.includes("records") && (give || program !== null)))
        throw notOpen(path);
      if (!kinds.includes("hidden") || program === null) continue;
      if (!program)
        throw new YoreError(`EACCES: ${path}: which program asks is not known`, "EACCES");
      const picked = chosen.get(program);
      if (picked && [...picked].some((folder) => holds(folder, folded(place)))) continue;
      await checkProgramMay(program, "hidden-files", { path: place });
    }
  }
  const check = async (use: Use, give = false) => {
    await admit(use, await placesOf(use), caller(), give);
  };

  /** Refuses another item at `at`, a way to `place`, than the one that `use`
   *  is for, and another folder around it. */
  async function requireSeen(
    { as, was, into, unchanged }: Use,
    at: string,
    place = at,
  ): Promise<void> {
    const shared = given.isShared?.(place) ?? false;
    if (into !== undefined && !isSeen(await ops.stat(dirname(at)), into, shared))
      throw anotherItem(dirname(place));
    if (was === undefined) return;
    const found = await ops.stat(at);
    const its = as === "open" ? found : (found?.link ?? found);
    if (!isSeen(its, was, shared, unchanged)) throw anotherItem(place);
  }

  /** What `made` is at `at`, a way to `place`, by now: as it was made when
   *  another item has that name. */
  async function asMade(made: RealStat, at: string, place: string): Promise<RealStat> {
    const now = await ops.stat(at);
    const shared = given.isShared?.(place) ?? false;
    return now && isSeen(now.link ?? now, made.link ?? made, shared) ? now : made;
  }

  const inUse = new Set<Holding>();

  /** Runs `run` on the real places of `uses` that are not only `judged`, in
   *  their order, for `program`: on `at`, which leads to them through the
   *  folders they are in where the host can do that. They lead nowhere else
   *  until it is done. `around` runs that, and may let go of it: then the places
   *  are free, and it keeps the folders it goes through until it ends. */
  async function using<T>(
    uses: readonly Use[],
    run: (at: string[], places: string[]) => Promise<T>,
    program = caller(),
    around: (work: () => Promise<T>) => Promise<T> = (work) => work(),
  ): Promise<T> {
    let admitted = "";
    for (;;) {
      const found = await Promise.all(uses.map(placesOf));
      const said = found.flat().join("\0");
      if (said !== admitted) {
        // Nobody is asked about what a link leads to that came in the way.
        for (const [n, use] of uses.entries()) await requireSeen(use, found[n]?.[0] ?? use.path);
        // One question at a time, and none while others wait for a place.
        for (const [n, use] of uses.entries()) await admit(use, found[n] ?? [], program);
        admitted = said;
      }
      const wanted = found.flatMap((each, n) =>
        each.map((place) => ({
          at: folded(place),
          alone: uses[n]?.alone === true,
          whole: uses[n]?.as === "itself",
        })),
      );
      const other = [...inUse].find((holding) =>
        holding.places.some((a) => wanted.some((b) => hinders(a, b) || hinders(b, a))),
      );
      if (other) {
        await other.done;
        continue;
      }
      let release = () => {};
      const mine: Holding = {
        places: wanted,
        done: new Promise((resolve) => {
          release = resolve;
        }),
      };
      inUse.add(mine);
      try {
        // Between the look and the hold it may have become another item.
        const now = await Promise.all(uses.map(placesOf));
        if (now.flat().join("\0") === admitted) {
          const work = uses.flatMap((use, n) => {
            const place = now[n]?.[0];
            return use.judged || place === undefined ? [] : [{ place, makes: use.makes, use }];
          });
          const real = work.map(({ place }) => place);
          const asSeen = async (at: string[]) => {
            for (const [n, { place, use }] of work.entries())
              await requireSeen(use, at[n] ?? place, place);
            return run(at, real);
          };
          return await around(() => (ops.within ? ops.within(work, asSeen) : asSeen(real)));
        }
      } finally {
        if (uses.some(({ alone }) => alone)) known = null;
        inUse.delete(mine);
        release();
      }
    }
  }

  const taking = <T>(
    path: string,
    take: (at: string, place: string) => Promise<T>,
    was?: SeenItem,
    unchanged?: boolean,
  ) =>
    using([{ path, as: "itself", alone: true, was, unchanged }], ([at = path], [place = path]) =>
      take(at, place),
    );
  const moving: KeptFiles["moving"] = (was, moved) => async (from, to, run) => {
    // The folder that has the name now, or none, whatever is there after a question.
    const into = ledTo(await ops.stat(dirname(to)));
    return using(
      [
        { path: from, as: "itself", alone: true, was },
        { path: to, as: "new", alone: true, makes: true, into },
      ],
      async ([source = from, target = to]) => {
        const item = await ops.stat(source);
        await run(source, target);
        if (item) moved(await asMade(item, target, to));
      },
    );
  };

  /** Whether what is at `path` is closed to `program`, asked or not. */
  async function closed(path: string, program: Program | null | undefined): Promise<boolean> {
    const kind = placeKind(await places(), await ops.placeOf(path));
    return kind === "kept" || (kind === "records" && program !== null);
  }

  /** The operations, for the program each work is done for, or for nobody. */
  function guarded(program: () => Program | null | undefined): KeptOperations {
    const open = <T>(
      path: string,
      run: (at: string, place: string) => Promise<T>,
      was?: SeenItem | null,
    ) =>
      using(
        [{ path, as: "open", was }],
        ([at = path], [place = path]) => run(at, place),
        program(),
      );
    /** `open`, giving what was read only if no link came to be there. */
    const read = <T>(path: string, run: (at: string) => Promise<T>, was?: SeenItem | null) =>
      open(
        path,
        async (at, place) => {
          const result = await run(at);
          // (Through its open folder none is followed.)
          if (at === place && (await ops.placeOf(at)) !== at) throw notOpen(path);
          return result;
        },
        was,
      );
    const { attributes } = ops;
    // (`attributes.set` below would wait for the place that is held.)
    const setAttribute: CopiesHeld["setAttribute"] = async (at, name, value) => {
      await attributes?.set(at, name, value);
    };
    const judged: Judged = {
      attributes: attributes && {
        ...attributes,
        set: (path, name, value, was) => open(path, (at) => attributes.set(at, name, value), was),
        remove: (path, name, was) => open(path, (at) => attributes.remove(at, name), was),
      },
      names: (path) => read(path, (at) => ops.names(at)),
      list: (path, was) => read(path, (at) => ops.list(at), was),
      read: (path, was) => read(path, (at) => ops.read(at), was),
      readAt: (path, offset, length) => read(path, (at) => ops.readAt(at, offset, length)),
      // The blob is read later, but the file is opened here, and stays open for it
      // (real-file-blobs.ts): what takes its name by then is not what is read.
      openBlob: ops.openBlob
        ? (path, type) =>
            read(path, async (at) => {
              if (!ops.openBlob) throw new Error("The file operation is gone");
              return ops.openBlob(at, type);
            })
        : undefined,
      write: (path, bytes, { was, into, unchanged, holds, isOld } = {}) =>
        using(
          // (A link that came there after the look is another item.)
          [{ path, as: unchanged ? "itself" : "open", was, into, unchanged }],
          ([at = path], [place = path]) => {
            if (!unchanged || was === undefined) return ops.write(at, bytes, holds);
            const shared = given.isShared?.(place) ?? false;
            return ops.write(at, bytes, holds, (item) => isSeen(item, was, shared, true), isOld);
          },
          program(),
        ),
      append: (path, bytes, { was, into } = {}) =>
        using([{ path, as: "open", was, into }], ([at = path]) => ops.append(at, bytes), program()),
      truncate: ops.truncate
        ? (path, length, was) =>
            open(
              path,
              (at) => {
                if (!ops.truncate) throw new Error("The file operation is gone");
                return ops.truncate(at, length);
              },
              was,
            )
        : undefined,
      writeAt: ops.writeAt
        ? (path, offset, bytes, was) =>
            open(
              path,
              (at) => {
                if (!ops.writeAt) throw new Error("The file operation is gone");
                return ops.writeAt(at, offset, bytes);
              },
              was,
            )
        : undefined,
      sync: ops.sync
        ? (path, was) =>
            open(
              path,
              async (at) => {
                await ops.sync?.(at);
              },
              was,
            )
        : undefined,
      mkdir: (path, recursive, into) =>
        using(
          [{ path, as: into ? "itself" : "open", makes: recursive, into }],
          ([at = path]) => ops.mkdir(at, recursive),
          program(),
        ),
      move: (from, to, options = {}, { was, into, unchanged, replaces, begun } = {}) => {
        const { onMade, onPart, run } = lettingGo(options, from, to);
        return using(
          [
            { path: from, as: "itself", alone: true, was, unchanged },
            { path: to, as: "new", alone: true, was: replaces, into },
            // What has the new name is taken away.
            ...(options.overwrite ? [{ path: to, as: "itself", judged: true } as const] : []),
          ],
          async ([source = from, target = to], [place = from, end = to]) => {
            // Another name in one folder: not in the one its path leads to by now.
            if (dirname(from) === dirname(to) && dirname(place) !== dirname(end))
              throw anotherItem(from);
            const item = await ops.stat(source);
            if (!item) throw new YoreError(`ENOENT: ${from}`, "ENOENT");
            // (The looks at the folder it goes to came after the one at it.)
            const its = item.link ?? item;
            const shared = given.isShared?.(place) ?? false;
            if (was !== undefined && !isSeen(its, was, shared, unchanged)) throw anotherItem(from);
            begun?.();
            const copies = await ops.move(source, target, {
              ...options,
              onMade,
              onPart,
              isMeant: (copied) => isSeen(copied, its, shared),
            });
            return { stat: await asMade(copies.get("")?.made ?? item, target, end), copies };
          },
          program(),
          run,
        );
      },
      copy: (from, to, { was, into, copied } = {}, watch = {}) => {
        const { onMade, onPart, run } = lettingGo(watch, from, to);
        return using(
          [
            { path: from, as: "itself", was },
            { path: to, as: "new", alone: true, into },
            // A link is copied as one: not one that leads to what is closed.
            { path: from, as: "open", judged: true },
          ],
          async ([source = from, target = to], [, end = to]) => {
            const copies = await ops.copy(source, target, { ...watch, onMade, onPart });
            const made = copies.get("")?.made;
            if (!made) throw new YoreError(`ENOENT: ${to}`, "ENOENT");
            await copied?.({ from: source, to: target, copies, setAttribute });
            return { stat: await asMade(made, target, end), copies };
          },
          program(),
          run,
        );
      },
      remove: (path, was) =>
        using(
          [{ path, as: "itself", alone: true, was }],
          ([at = path]) => ops.remove(at),
          program(),
        ),
      link: ops.link
        ? (path, target) =>
            using(
              [
                { path, as: "new", alone: true },
                // A program could put a link to the home folder in the place of
                // another folder: what is closed there would be one name away.
                { path: target, as: program() === null ? "open" : "whole", judged: true },
              ],
              async ([at = path]) => {
                await ops.link?.(at, target);
              },
              program(),
            )
        : undefined,
      hold: ops.hold
        ? async (path) => {
            const who = program();
            if (await closed(path, who)) return null;
            // It shows nothing of what is there, so nobody is asked.
            return using(
              [{ path, as: "open" }],
              async ([at = path], [place = path]) =>
                (await closed(place, who)) ? null : ((await ops.hold?.(at)) ?? null),
              null,
            );
          }
        : undefined,
      isWritable: async (path) => !(await closed(path, program())) && ops.isWritable(path),
    };
    return { ...ops, ...judged };
  }

  return {
    ops: guarded(caller),
    look: guarded(() => null),
    open: (path) => check({ path, as: "open" }),
    whole: (path) => check({ path, as: "itself" }),
    // Not the link itself: what it leads to is what goes.
    give: (path) => check({ path, as: "whole" }, true),
    taking,
    moving,
    async picked(program, paths) {
      const set = chosen.get(program) ?? new Set();
      chosen.set(program, set);
      for (const path of paths) {
        const [all, place] = await Promise.all([places(), ops.placeOf(path)]);
        const kind = placeKind(all, place) ?? (await wasBefore(all, place, false));
        if (kind === "hidden") set.add(folded(place));
      }
    },
  };
}
