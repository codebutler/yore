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
// A path is judged by the real place it leads to, not by how it is spelled.
// Listing the folder they are in may still show that they are there.
import { YoreError } from "../../../std/errors.ts";
import type { RealFileOperations } from "../../../platform/real-files.ts";
import { caller } from "../../program/internal/calling.ts";
import type { Program } from "../../program/internal/program.ts";
import { checkProgramMay } from "../../scripting/internal/permissions.ts";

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
  readonly yore?: readonly string[];
  /** Folders asked about like the hidden ones, wherever they are. */
  readonly asked?: readonly string[];
  /** Folders in any of these that hold only the user's own files. */
  readonly open?: readonly string[];
  /** The services' records in the app data. */
  readonly records?: readonly string[];
}

/** The app data folders that are no app's, but hold a service's keys. */
export const SERVICE_RECORDS: readonly string[] = ["sync"];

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
  if (places.yore?.some((folder) => holds(folded(folder), at))) return "kept";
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

/** What the folder `place` has in it, somewhere: the more closed of the two. */
export function placeHolds(places: KeptPlaces, place: string): "kept" | "hidden" | null {
  const at = folded(place);
  const inside = (folder: string) => holds(at, folded(folder));
  if (inside(places.appDataRoot) || places.yore?.some(inside)) return "kept";
  return inside(places.home) || places.asked?.some(inside) ? "hidden" : null;
}

export interface KeptFiles {
  /** The operations, refusing what would reach what Yore keeps, and asking
   *  before a program reaches what is hidden. */
  readonly ops: RealFileOperations;
  /** The same for the file system's own looks about, which are nobody's: they
   *  ask nothing, and tell no program what they found. */
  readonly look: RealFileOperations;
  /** Whether what is at `path` may be reached now: rejects when it may not. */
  open(path: string): Promise<void>;
  /** The same of all that is at and in `path`, before it is moved, copied or
   *  removed whole. */
  whole(path: string): Promise<void>;
  /** The same before the folder at `path` leaves the computer with all that is
   *  in it, shared or synced: nothing of Yore's own goes, whoever asks. */
  give(path: string): Promise<void>;
  /** The user picked `paths` for `program`: these are not asked about. A
   *  hidden folder counts with all that is in it; who picks the home folder
   *  has not picked what is hidden there. */
  picked(program: Program, paths: readonly string[]): Promise<void>;
}

const PLACES_MS = 1000;

interface Admission {
  /** A link at the path is meant, not what it leads to. */
  readonly itself?: boolean;
  /** All that is in it, too. */
  readonly whole?: boolean;
  /** It leaves the computer. */
  readonly give?: boolean;
  /** Whose doing it is, when not the caller's. */
  readonly by?: null;
}

/** What of the operations is passed on as it is: it says that an item is there
 *  and where it is, and nothing of what is in it. */
type Untouched =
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
  [Name in Exclude<keyof RealFileOperations, Untouched>]: RealFileOperations[Name];
};

export function keepYoreFiles(ops: RealFileOperations, given: Omit<KeptPlaces, "home">): KeptFiles {
  /** Where the folders really are: they may be links, or be made later. Looked
   *  up anew after a while, not for each of a folder's files. */
  let known: { readonly until: number; readonly places: Promise<KeptPlaces> } | null = null;
  const places = (): Promise<KeptPlaces> => {
    const now = performance.now();
    if (!known || now > known.until) known = { until: now + PLACES_MS, places: look() };
    return known.places;
  };
  const look = async (): Promise<KeptPlaces> => {
    const real = (folders: readonly string[] = []) =>
      Promise.all(folders.map((folder) => ops.placeOf(folder)));
    const [home, appDataRoot, yore, asked, open, records] = await Promise.all([
      ops.placeOf(ops.homeDirectory()),
      ops.placeOf(given.appDataRoot),
      real(given.yore),
      real(given.asked),
      real(given.open),
      real(given.records),
    ]);
    return { home, appDataRoot, yore, asked, open, records };
  };
  const chosen = new WeakMap<Program, Set<string>>();
  const refused = (path: string) =>
    new YoreError(`EACCES: ${path} is Yore's own, and not open to programs`, "EACCES");

  async function admit(
    path: string,
    { itself = false, whole = false, give = false, by }: Admission = {},
  ): Promise<void> {
    const program = by === undefined ? caller() : by;
    const [all, place] = await Promise.all([places(), ops.placeOf(path, itself)]);
    const kind = placeKind(all, place) ?? (whole ? placeHolds(all, place) : null);
    if (kind === "kept" || (kind === "records" && (give || program !== null))) throw refused(path);
    if (kind !== "hidden" || program === null) return;
    if (!program) throw new YoreError(`EACCES: ${path}: which program asks is not known`, "EACCES");
    const picked = chosen.get(program);
    if (picked && [...picked].some((folder) => holds(folder, folded(place)))) return;
    await checkProgramMay(program, "hidden-files", { path: place });
  }

  return {
    open: (path) => admit(path),
    whole: (path) => admit(path, { itself: true, whole: true }),
    // Not the link itself: what it leads to is what goes.
    give: (path) => admit(path, { whole: true, give: true }),
    ops: guarded(),
    look: guarded(null),
    async picked(program, paths) {
      const set = chosen.get(program) ?? new Set();
      chosen.set(program, set);
      for (const path of paths) {
        const place = await ops.placeOf(path);
        if (placeKind(await places(), place) === "hidden") set.add(folded(place));
      }
    },
  };

  /** Whether what is at `path` is closed to who is at work, asked or not. */
  async function closed(path: string, by?: null): Promise<boolean> {
    const kind = placeKind(await places(), await ops.placeOf(path));
    return kind === "kept" || (kind === "records" && by === undefined && caller() !== null);
  }

  function guarded(by?: null): RealFileOperations {
    const as = by === undefined ? {} : { by };
    const open = (path: string) => admit(path, as);
    const whole = (path: string) => admit(path, { ...as, itself: true, whole: true });
    const { attributes } = ops;
    const judged: Judged = {
      attributes: attributes && {
        ...attributes,
        async set(path, name, value) {
          await open(path);
          await attributes.set(path, name, value);
        },
        async remove(path, name) {
          await open(path);
          await attributes.remove(path, name);
        },
      },
      async list(path) {
        await open(path);
        return ops.list(path);
      },
      async read(path) {
        await open(path);
        return ops.read(path);
      },
      async readAt(path, offset, length) {
        await open(path);
        return ops.readAt(path, offset, length);
      },
      openBlob: ops.openBlob
        ? async (path, type) => {
            await open(path);
            if (!ops.openBlob) throw new Error("The file operation is gone");
            return ops.openBlob(path, type);
          }
        : undefined,
      async write(path, bytes) {
        await open(path);
        await ops.write(path, bytes);
      },
      async append(path, bytes) {
        await open(path);
        await ops.append(path, bytes);
      },
      truncate: ops.truncate
        ? async (path, length) => {
            await open(path);
            await ops.truncate?.(path, length);
          }
        : undefined,
      async mkdir(path, recursive) {
        await open(path);
        await ops.mkdir(path, recursive);
      },
      async move(from, to, options) {
        await whole(from);
        await open(to);
        // What has the new name is taken away.
        if (options?.overwrite) await whole(to);
        await ops.move(from, to, options);
      },
      async copy(from, to) {
        await open(from);
        await whole(from);
        await open(to);
        await ops.copy(from, to);
      },
      async remove(path) {
        await whole(path);
        await ops.remove(path);
      },
      link: ops.link
        ? async (path, target) => {
            await open(path);
            // A program that could make a link to the home folder could put it
            // in the place of a folder that was just looked at.
            if (by === undefined && caller() !== null) await whole(target);
            else await open(target);
            await ops.link?.(path, target);
          }
        : undefined,
      hold: ops.hold
        ? async (path) => ((await closed(path, by)) ? null : ((await ops.hold?.(path)) ?? null))
        : undefined,
      isWritable: async (path) => !(await closed(path, by)) && ops.isWritable(path),
    };
    return { ...ops, ...judged };
  }
}
