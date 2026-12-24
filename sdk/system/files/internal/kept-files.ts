// Yore's own settings, key and records, closed to the file system.
//
// A standalone app and its programs reach the computer's real files through
// one file system (real-file-system.ts). Yore's own databases lie beside the
// apps' data folders there: the system preferences with every switch that lets
// somebody in, the identity's private key, the answers the user gave to
// permission questions, and the settings of each app. A program that could
// write or read them would need none of the questions the services ask. So no
// one reads or changes them as files, whoever asks; Yore opens them itself,
// and not through here.
//
// A path is judged by the real place it leads to, not by how it is spelled. A
// listing may still show that the files are there.
//
// Judging a path and using it are two steps, and a program can do other work
// between them. So an operation runs on the place that was judged, and while
// it runs nothing else done through the same file system may move, copy or
// link an item there, or a folder around it. (Another process can: closing
// that takes a host that opens each folder of a path in turn.)
import { YoreError } from "../../../std/errors.ts";
import type { RealFileOperations, RealMoving } from "../../../platform/real-files.ts";

/** Two spellings of one name (a volume may not tell case, nor how an accent
 *  is written) as one text. */
const folded = (path: string): string => path.normalize("NFC").toLowerCase();

/** Whether the folder `folder` is `place` or has it in it (both folded). */
const holds = (folder: string, place: string): boolean =>
  place === folder || place.startsWith(folder.endsWith("/") ? folder : `${folder}/`);

/** The places a file system judges by, each a real one. */
export interface KeptPlaces {
  /** The folder of the apps' data folders, open but for what Yore keeps
   *  beside those: its databases and what SQLite writes beside them, and the
   *  settings of each app. */
  readonly appDataRoot: string;
  /** Other folders of Yore's own. */
  readonly yore: readonly string[];
  /** Folders in one of those that hold only the user's own files. */
  readonly open?: readonly string[];
}

/** What of `place` Yore keeps for itself: `kept` is one of its own files or
 *  folders (or in one), `holds` a folder they are in, and null neither. */
export function keptPlace(places: KeptPlaces, place: string): "kept" | "holds" | null {
  const root = folded(places.appDataRoot);
  const at = folded(place);
  if (holds(at, root)) return "holds";
  if (holds(root, at)) {
    const first = at.slice(root.length + 1).split("/", 1)[0] ?? "";
    return first === "profiles" || first.includes(".sqlite3") ? "kept" : null;
  }
  if (places.open?.some((folder) => holds(folded(folder), at))) return null;
  if (places.yore.some((folder) => holds(folded(folder), at))) return "kept";
  // A process of the user's, seen as files: its memory, what it was started
  // with, and its own way to every file it has open.
  if (/^\/proc\/\d+(\/|$)/.test(at)) return "kept";
  return places.yore.some((folder) => holds(at, folded(folder))) ? "holds" : null;
}

/** An item an operation uses. */
interface Use {
  readonly path: string;
  /** `open`: what is at the path, a link followed. `itself`: the item at the
   *  path with all that is in it, a link not followed. `new`: an item gets
   *  this name. */
  readonly as: "open" | "itself" | "new";
  /** The path may lead to another item afterwards: nobody else uses the place
   *  meanwhile. */
  readonly alone?: boolean;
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
  /** The operations, refusing what would read or change what Yore keeps. */
  readonly ops: RealFileOperations;
  /** Refuses `path` when it is one of the kept files, or a folder with them
   *  in it: before a whole folder is removed. */
  whole(path: string): Promise<void>;
  /** Runs `take`, which moves the item at `path` away, on its real place. */
  taking<T>(path: string, take: (at: string) => Promise<T>): Promise<T>;
  /** For who moves an item by other ways than the operations. */
  readonly moving: RealMoving;
}

/** What of the operations is passed on as it is: it says that an item is there
 *  and where it is, and nothing of what is in it. */
type Untouched =
  | "stat"
  | "realPath"
  | "placeOf"
  | "pathOfInode"
  | "pathNeedsHold"
  | "homeDirectory"
  | "watch";
/** Every other one, optional ones too: a new operation does not compile until
 *  it is judged below, or named above. */
type Judged = {
  [Name in Exclude<keyof RealFileOperations, Untouched>]: RealFileOperations[Name];
};

const dirname = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
/** The name of `path`, in `folder`. */
const inFolder = (folder: string, path: string) =>
  `${folder === "/" ? "" : folder}${path.slice(path.lastIndexOf("/"))}`;

export function keepYoreFiles(ops: RealFileOperations, given: KeptPlaces): KeptFiles {
  const real = (folders: readonly string[] = []) =>
    Promise.all(folders.map((folder) => ops.placeOf(folder)));
  const kindOf = async (place: string) => {
    // Each time: they may be links, or be made later.
    const [appDataRoot, yore, open] = await Promise.all([
      ops.placeOf(given.appDataRoot),
      real(given.yore),
      real(given.open),
    ]);
    return keptPlace({ appDataRoot, yore, open }, place);
  };
  const refused = (path: string) =>
    new YoreError(`EACCES: ${path} is Yore's own, and not open to programs`, "EACCES");

  /** The real places of `use`, the one to work on first; refuses Yore's own. */
  async function placesOf({ path, as }: Use): Promise<readonly [string, ...string[]]> {
    const leads = await ops.placeOf(path, as === "itself");
    // By the name that is given (`placeOf` gives the one that is stored).
    const places: readonly [string, ...string[]] =
      as === "new" ? [inFolder(await ops.placeOf(dirname(path)), path), leads] : [leads];
    for (const place of places) {
      const kind = await kindOf(place);
      if (kind === "kept" || (kind !== null && as === "itself")) throw refused(path);
    }
    return places;
  }

  const inUse = new Set<Holding>();

  /** Runs `run` on the real places of `uses`, in their order. They lead
   *  nowhere else until it is done. */
  async function using<T>(uses: readonly Use[], run: (at: string[]) => Promise<T>): Promise<T> {
    for (;;) {
      const found = await Promise.all(uses.map(placesOf));
      const places = found.flatMap((each, n) =>
        each.map((place) => ({
          at: folded(place),
          alone: uses[n]?.alone === true,
          whole: uses[n]?.as === "itself",
        })),
      );
      const other = [...inUse].find((holding) =>
        holding.places.some((a) => places.some((b) => hinders(a, b) || hinders(b, a))),
      );
      if (other) {
        await other.done;
        continue;
      }
      let release = () => {};
      const mine: Holding = {
        places,
        done: new Promise((resolve) => {
          release = resolve;
        }),
      };
      inUse.add(mine);
      try {
        // Between the look and the hold it may have become another item.
        const now = await Promise.all(uses.map(placesOf));
        if (now.flat().join("\0") === found.flat().join("\0"))
          return await run(now.map(([at]) => at));
      } finally {
        inUse.delete(mine);
        release();
      }
    }
  }

  const open = <T>(path: string, run: (at: string) => Promise<T>) =>
    using([{ path, as: "open" }], ([at = path]) => run(at));
  /** `open`, giving what was read only if no link came to be there. */
  const read = <T>(path: string, run: (at: string) => Promise<T>) =>
    open(path, async (at) => {
      const result = await run(at);
      if ((await ops.placeOf(at)) !== at) throw refused(path);
      return result;
    });
  const taking = <T>(path: string, take: (at: string) => Promise<T>) =>
    using([{ path, as: "itself", alone: true }], ([at = path]) => take(at));
  const moving: RealMoving = (from, to, run) =>
    using(
      [
        { path: from, as: "itself", alone: true },
        { path: to, as: "new", alone: true },
      ],
      ([source = from, target = to]) => run(source, target),
    );

  const { attributes } = ops;
  const judged: Judged = {
    attributes: attributes && {
      ...attributes,
      set: (path, name, value) => open(path, (at) => attributes.set(at, name, value)),
      remove: (path, name) => open(path, (at) => attributes.remove(at, name)),
    },
    list: (path) => read(path, (at) => ops.list(at)),
    read: (path) => read(path, (at) => ops.read(at)),
    readAt: (path, offset, length) => read(path, (at) => ops.readAt(at, offset, length)),
    write: (path, bytes) => open(path, (at) => ops.write(at, bytes)),
    append: (path, bytes) => open(path, (at) => ops.append(at, bytes)),
    mkdir: (path, recursive) => open(path, (at) => ops.mkdir(at, recursive)),
    move: (from, to, options) =>
      using(
        [
          { path: from, as: "itself", alone: true },
          { path: to, as: "new", alone: true },
          // What has the new name is taken away.
          ...(options?.overwrite ? [{ path: to, as: "itself" } as const] : []),
        ],
        ([source = from, target = to]) => ops.move(source, target, options),
      ),
    copy: (from, to) =>
      using(
        [
          { path: from, as: "itself" },
          { path: to, as: "new", alone: true },
          // A link is copied as one: not one that leads to what is kept.
          { path: from, as: "open" },
        ],
        ([source = from, target = to]) => ops.copy(source, target),
      ),
    remove: (path) => taking(path, (at) => ops.remove(at)),
    link: ops.link
      ? (path, target) =>
          using(
            [
              { path, as: "new", alone: true },
              { path: target, as: "open" },
            ],
            async ([at = path]) => {
              await ops.link?.(at, target);
            },
          )
      : undefined,
    hold: ops.hold
      ? async (path) =>
          (await kindOf(await ops.placeOf(path))) === "kept"
            ? null
            : open(path, async (at) => (await ops.hold?.(at)) ?? null)
      : undefined,
    isWritable: async (path) =>
      (await kindOf(await ops.placeOf(path))) !== "kept" && ops.isWritable(path),
  };
  return {
    ops: { ...ops, ...judged },
    async whole(path) {
      await placesOf({ path, as: "itself" });
    },
    taking,
    moving,
  };
}
