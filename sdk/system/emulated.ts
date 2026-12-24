// Programs an emulator runs without a machine of their own: Windows programs
// in Berrrywine, classic Mac ones in Executor. One that did not come with Yore
// is asked about before it first runs, and gets one of two things: its own
// folder and nothing else, or what the user has (files, clipboard, network).
// The two apps decide what is theirs; everything about the question is here.
//
// The answer belongs to the content: the program and every program and library
// beside it, so another file under the same name, or a library put next to a
// program already allowed, is asked about again. A program that a running one
// starts is covered by its answer. Settings ▸ Security lists the answers.

import { isBelow, mayHoldPrograms } from "../platform/hidden-links.ts";
import { YoreError } from "../std/errors.ts";
import {
  moveOne,
  notThere,
  removeOne,
  within,
  type DriveFiles,
} from "./emulated/internal/folder.ts";
import { appDataFolder, folder, isEjectable, list, listMounts, type FolderName } from "./files.ts";
import {
  fileOperation,
  folderKind,
  hasLinks,
  isSharedPlace,
  isShareTop,
  realPathOf,
  yoreFolders,
} from "./files/internal/files-binding.ts";
import {
  emulatedKey,
  loadPermissions,
  PermissionError,
  setPermission,
  type EmulatedAccess,
} from "./scripting/internal/permissions.ts";

export type { EmulatedAccess } from "./scripting/internal/permissions.ts";
export { linksUp, takeFolder, TakenFolder } from "./emulated/internal/folder.ts";
export type { DriveFiles, DriveRecord, TakenFile } from "./emulated/internal/folder.ts";

/** A piece of a file: its bytes, or what else tells it from another. */
export type ContentPart = Blob | Uint8Array | string;

/** A program or library file, by its place beside the program. */
export interface CodeFile {
  readonly path: string;
  readonly parts: readonly ContentPart[];
}

/** A program about to start. */
export interface EmulatedProgram {
  /** What the question calls it. */
  readonly name: string;
  /** Its file. */
  readonly path: string;
  /** The folder it has to itself (`programPlace`), or null. */
  readonly folder: string | null;
  /** What it is: `codeDigest` of it and the code beside it. */
  readonly digest: string;
  /** It is no emulator's guest: the computer runs it, as any program. */
  readonly native?: boolean;
}

/** A program or library file, by the digest of its bytes. */
export interface DigestedCode {
  readonly path: string;
  readonly digest: string;
}

const bytesOf = async (part: ContentPart): Promise<Uint8Array> =>
  typeof part === "string"
    ? new TextEncoder().encode(part)
    : part instanceof Blob
      ? new Uint8Array(await part.arrayBuffer())
      : part;

/** The SHA-256 of a file's parts, each after its length. A file of one part
 *  has the digest of its bytes. */
export async function contentDigest(parts: readonly ContentPart[]): Promise<string> {
  const pieces: Uint8Array[] = [];
  for (const part of parts) {
    // Each is read by itself. Joined to others in a Blob, one that is a file on
    // the computer's disk may count as empty (Bun), and two programs of the
    // same length would be the same one.
    const piece = await bytesOf(part);
    if (parts.length > 1) pieces.push(new TextEncoder().encode(`${String(piece.length)}:`));
    pieces.push(piece);
  }
  const bytes = new Uint8Array(pieces.reduce((length, piece) => length + piece.length, 0));
  let at = 0;
  for (const piece of pieces) {
    bytes.set(piece, at);
    at += piece.length;
  }
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** One digest of a program and the code beside it. */
export async function codeDigest(files: readonly CodeFile[]): Promise<string> {
  const code: DigestedCode[] = [];
  for (const { path, parts } of files) code.push({ path, digest: await contentDigest(parts) });
  return digestOfCode(code);
}

/** `codeDigest` of files whose own digests are known. */
export function digestOfCode(code: readonly DigestedCode[]): Promise<string> {
  const lines = code.map(({ path, digest }) => `${digest} ${path}`);
  return contentDigest([lines.sort().join("\n")]);
}

const SHARED: readonly FolderName[] = [
  "home",
  "documents",
  "desktop",
  "downloads",
  "music",
  "movies",
  "pictures",
  "games",
  "trash",
  "shared",
  "site",
  "sync",
];

function sharedFolders(): string[] {
  return SHARED.flatMap((name) => {
    try {
      return [folder(name)];
    } catch {
      return []; // not every platform has them all
    }
  });
}

/** What the user's folders are called where nobody named them. */
const USUAL = ["Desktop", "Documents", "Downloads", "Movies", "Music", "Pictures", "Videos"];

/** What `dir` is besides a folder with a program in it: the top of a disc, or
 *  one that holds other things too. Null: neither, as far as can be told here. */
function kindOf(dir: string): "disc" | "wide" | null {
  const known = folderKind(dir);
  if (known) return known;
  if (isShareTop(dir)) return "wide";
  const volume = isEjectable(dir) && listMounts().find((it) => it.path === dir);
  return volume ? (volume.writable === "no" ? "disc" : "wide") : null;
}

const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/"));

/** Where a program lies. */
export interface ProgramPlace {
  /** The folder that is the program's own, by where it really is: the one to ask
   *  about, to name and to give. Null: it lies among other files. */
  readonly folder: string | null;
  /** Other computers write there too: what was asked about may be another program
   *  by the time it starts. So it is copied, with its folder, and never started
   *  from there, and the copy is what is asked about. */
  readonly isShared: boolean;
}

/**
 * Where the program at `path` lies. The folder it is in is its own, but for one
 * that holds other things too: Home, Desktop, Downloads and the like, any folder
 * around one of them, the top of a drive or of what another computer shares, a
 * folder where everybody puts things, or an app's data. Of that only the folders
 * inside `programs`, where the app keeps programs, count.
 *
 * A disc is one thing, that nobody adds to: a program at its top has all of it.
 * A disk that can be written holds whatever its user put there.
 *
 * Links change nothing about that. The folder is judged as it is spelled and as
 * where it really is, each against those folders as they are spelled and where
 * they really are. One that cannot be told is nobody's, and may be shared. A
 * folder on the disk that `.games` leads to is its program's as any other is
 * (`mayHoldPrograms`).
 */
export async function programPlace(
  path: string,
  ...programs: readonly string[]
): Promise<ProgramPlace> {
  const dir = parentOf(path);
  try {
    const [file, real] = await Promise.all([realPathOf(path), realPathOf(dir)]);
    if (file === null || real === null) return { folder: null, isShared: true };
    const isShared = [path, dir, file, real].some(isSharedPlace);
    // A program that is a link lies elsewhere than the folder with the link.
    if (parentOf(file) !== real) return { folder: null, isShared };
    const [shared, kept, hidden] = await Promise.all([
      bothWays([...sharedFolders(), ...USUAL.map((name) => `${folder("home")}/${name}`)]),
      bothWays(programs),
      privateFolders(),
    ]);
    const isOwn = (it: string) =>
      parentOf(it) !== "" &&
      ![...shared, ...hidden.places].some((other) => within(other, folded(it))) &&
      !isIn(asSeenFrom(hidden, folded(it)), folded(it), kept);
    const kind = kindOf(real);
    if (kind === "disc") return { folder: real, isShared };
    // Only the app itself writes to those of its folders that are private.
    const isWide = kind === "wide" && !isIn(asSeenFrom(hidden, folded(real)), folded(real));
    return { folder: !isWide && isOwn(dir) && isOwn(real) ? real : null, isShared };
  } catch (error) {
    console.warn("[emulated] where a program lies cannot be told:", error);
    return { folder: null, isShared: true };
  }
}

/** One spelling of a path, whatever case or Unicode form a disk lets through. */
const folded = (path: string) =>
  path
    .normalize("NFKD")
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .toUpperCase()
    .toLowerCase()
    .normalize("NFC");

/** The Library: where the apps keep what is theirs, the emulated programs' own
 *  folders and profiles included. */
export const libraryFolders = (): string[] => [
  `${folder("home")}/Library`,
  parentOf(appDataFolder("programs")),
  ...yoreFolders(),
];

/** Whether a path (`folded`) is a hidden file of `home`, or in a hidden folder
 *  there: at its top, where the keys and the settings of everything else are. */
const isDotFile = (path: string, home: string) => path.startsWith(`${home}/.`);

/** Whether a path is spelled as one no emulated program sees among the user's
 *  files: the Library, or a hidden file or folder of the home folder. */
function isPrivateName(path: string): boolean {
  return (
    isDotFile(folded(path), folded(folder("home"))) ||
    libraryFolders().some((library) => within(folded(path), folded(library)))
  );
}

type RealPath = (path: string) => Promise<string | null>;

/** Says where a path leads; one with nothing there, where it would be. */
const leadsBy = (realPath: RealPath) =>
  async function leads(path: string): Promise<string> {
    return (
      (await realPath(path)) ??
      `${await leads(parentOf(path) || "/")}${path.slice(path.lastIndexOf("/"))}`
    );
  };

/** Places that are private (`folded`). */
interface PrivatePlaces {
  readonly places: readonly string[];
  /** Those of them below which a folder may be a program's own
   *  (`mayHoldPrograms`): where the link leads, and the link. */
  readonly holding: readonly string[];
}

/** What is private for a program in `dir` (`folded`): not the place its folder is
 *  one of many in. */
const hiddenFrom = ({ places, holding }: PrivatePlaces, dir: string): readonly string[] =>
  places.filter((it) => !(holding.includes(it) && isBelow(it, dir)));

/** Where the Library is, and what the hidden files of the home folder are links
 *  to, which is as private. */
async function privatePlacesOn(
  files: Pick<DriveFiles, "list">,
  leads: (path: string) => Promise<string>,
): Promise<PrivatePlaces> {
  const home = folder("home");
  const [top, entries, ...found] = await Promise.all([
    leads(home).then(folded),
    files.list(home),
    ...libraryFolders().map((it) => leads(it).then(folded)),
  ]);
  const behind = await Promise.all(
    entries
      .map(({ name = "" }) => name)
      .filter((name) => name.startsWith("."))
      .map(async (name) => {
        const to = folded(await leads(`${home}/${name}`));
        const link = [`${home}/${name}`, `${top}/${name}`].map(folded);
        return { to, link, holds: mayHoldPrograms(name, to, top) };
      }),
  );
  // A link to all of the home folder hides itself and no more.
  const links = behind.filter(({ to }) => !within(top, to));
  const closed = [...found, ...links.filter(({ holds }) => !holds).map(({ to }) => to)];
  const holding = links
    .filter(({ to, holds }) => holds && !closed.includes(to))
    .flatMap(({ to, link }) => [to, ...link]);
  return { places: [...closed, ...holding], holding };
}

/** Where a folder that others are held against is. One that leads nowhere now,
 *  as to a disk that is not in, has only its name. */
const whereabouts = (path: string) => leadsBy(realPathOf)(path).catch(() => path);

/** Folders as they are spelled and where they really are (`folded`). */
const bothWays = async (paths: readonly string[]): Promise<string[]> =>
  [...paths, ...(await Promise.all(paths.map(whereabouts)))].map(folded);

/** What is private on the computer, as it is spelled and where it really is. */
interface PrivateFolders extends PrivatePlaces {
  readonly homes: readonly string[];
}
async function privateFolders(): Promise<PrivateFolders> {
  const [homes, places, behind] = await Promise.all([
    bothWays([folder("home")]),
    bothWays(libraryFolders()),
    hasLinks() ? privatePlacesOn({ list }, whereabouts) : { places: [], holding: [] },
  ]);
  return { homes, places: [...places, ...behind.places], holding: behind.holding };
}

/** `hiddenFrom`, for a folder that may be spelled by way of a hidden link. */
const asSeenFrom = (
  hidden: PrivateFolders,
  dir: string,
): Pick<PrivateFolders, "homes" | "places"> => ({
  homes: hidden.homes.filter(
    (home) => !hidden.holding.some((it) => isDotFile(it, home) && isBelow(it, dir)),
  ),
  places: hiddenFrom(hidden, dir),
});

/** Whether `at` (`folded`) is in one of them. `kept`: folders in there that are
 *  none of it. */
function isIn(
  { homes, places }: Pick<PrivateFolders, "homes" | "places">,
  at: string,
  kept: readonly string[] = [],
): boolean {
  const hidden = homes
    .filter((home) => isDotFile(at, home))
    .map((home) =>
      at
        .split("/")
        .slice(0, home.split("/").length + 1)
        .join("/"),
    );
  return [...places, ...hidden].some(
    (place) =>
      within(at, place) && !kept.some((it) => at !== it && within(at, it) && within(it, place)),
  );
}

/** Whether a path is one no emulated program sees among the user's files, by its
 *  name or by where it leads: the Library, a hidden file or folder of the home
 *  folder, or what one of those is a link to. So is one that cannot be told. */
export async function isPrivate(path: string): Promise<boolean> {
  if (isPrivateName(path)) return true;
  try {
    const [hidden, at] = await Promise.all([privateFolders(), leadsBy(realPathOf)(path)]);
    return isIn(hidden, folded(path)) || isIn(hidden, folded(at));
  } catch {
    return true;
  }
}

/**
 * What an emulated program sees of a folder it is given. Every drive and volume
 * of both engines is made of this and nothing else. Nothing outside the folder
 * is there (the folders on the way to it are, so that it can be a drive's
 * content), and of the home folder all but what is private (`isPrivate`): a
 * folder in the Library is only given by itself, by the engine that keeps it for
 * the program, and so is one below where `.games` leads (`programPlace`).
 *
 * A path that is not spelled out, or leads elsewhere through a link, is not
 * there, and neither is one of which the disk cannot say where it leads.
 */
export function programView<F extends DriveFiles>(files: F, dir: string): F {
  const kept = isPrivateName(dir);
  const realPath = files.realPath?.bind(files) ?? realPathOf;
  const leads = leadsBy(realPath);
  let lastRead: { at: number; places: Promise<PrivatePlaces> } | null = null;
  /** Fails when any of it cannot be told. Read again before anything is changed,
   *  and otherwise when what is known is a second old. A reading that failed is
   *  not kept. */
  const privatePlaces = (again = false): Promise<PrivatePlaces> => {
    if (!again && lastRead && performance.now() - lastRead.at < 1000) return lastRead.places;
    const read = { at: performance.now(), places: privatePlacesOn(files, leads) };
    lastRead = read;
    read.places.catch(() => {
      if (lastRead === read) lastRead = null;
    });
    return read.places;
  };
  const spelledOut = (path: string) =>
    path === "/" || /^(?:\/(?!\.{1,2}(?:\/|$))[^/]+)+$/.test(path);
  const inside = async (path: string, toChange = false): Promise<boolean> => {
    if (!spelledOut(path) || !within(path, dir) || (!kept && isPrivateName(path))) return false;
    try {
      const [at = "", top = "", home = ""] = await Promise.all(
        [path, dir, folder("home")].map((it) => leads(it).then(folded)),
      );
      if (!within(at, top)) return false;
      if (kept) return true;
      const places = hiddenFrom(await privatePlaces(toChange), top);
      return !isDotFile(at, home) && !places.some((it) => within(at, it));
    } catch {
      return false;
    }
  };
  const above = (path: string) => dir.startsWith(path === "/" ? path : `${path}/`);
  const only =
    <A extends unknown[], R>(does: (path: string, ...rest: A) => Promise<R>, toChange = false) =>
    async (path: string, ...rest: A): Promise<R> => {
      if (!(await inside(path, toChange))) throw notThere(path);
      return does(path, ...rest);
    };
  const change = <A extends unknown[], R>(does: (path: string, ...rest: A) => Promise<R>) =>
    only(does, true);
  /** Not what holds something private: elsewhere that would be in sight. */
  const mayMove = async (path: string) => {
    if (kept) return;
    const at = folded(await leads(path));
    const places = [...libraryFolders().map(folded), ...(await privatePlaces()).places];
    if (places.some((it) => within(it, folded(path)) || within(it, at)))
      throw new YoreError(`not to be moved: ${path}`, "EPERM");
  };
  return {
    ...files,
    realPath,
    stat: async (path: string) => (above(path) || (await inside(path)) ? files.stat(path) : null),
    list: async (path: string, options?: { hidden?: boolean }) => {
      if (!above(path) && !(await inside(path))) throw notThere(path);
      const entries = await files.list(path, options);
      const there = await Promise.all(
        entries.map(async ({ name = "" }) => {
          const child = `${path === "/" ? "" : path}/${name}`;
          return above(child) || inside(child);
        }),
      );
      return entries.filter((_, index) => there[index]);
    },
    readBlob: only((path) => files.readBlob(path)),
    write: change((path, record: object) => files.write(path, record)),
    mkdir: change((path) => files.mkdir(path)),
    remove: change(async (path) => {
      await mayMove(path);
      return removeOne(files, path);
    }),
    move: change(async (from: string, to: string, opts?: { readonly overwrite: boolean }) => {
      if (!(await inside(to))) throw notThere(to);
      await mayMove(from);
      await mayMove(to);
      return moveOne(files, from, to, opts);
    }),
    ...(files.throwAway && {
      throwAway: change(async (path: string, was: string) => {
        if (!(await inside(was))) throw notThere(was);
        await mayMove(path);
        return files.throwAway?.(path, was);
      }),
    }),
    ...(files.patch && {
      patch: change(async (path: string, fields: object) => files.patch?.(path, fields)),
    }),
    ...(files.readFork && {
      readFork: only(async (path: string, name: string) => files.readFork?.(path, name) ?? null),
    }),
  };
}

/** `DriveFiles.throwAway` for the files of this computer. */
export const throwAway = (path: string, was: string): Promise<string> =>
  fileOperation("moveToTrash")(path, was);

/** Makes the folder the app keeps for a program that has none of its own. One
 *  that is another program where it came from now gets another folder: what the
 *  earlier one saved stays in that one's. */
export async function keptFolder(
  files: Pick<DriveFiles, "mkdir">,
  app: string,
  name: string,
  digest: string,
): Promise<string> {
  const safe = name.replace(/[/\\:]/g, "-").trim() || "Program";
  let path = appDataFolder(app);
  await files.mkdir(path).catch(() => {});
  for (const part of ["Kept", `${safe} (${digest.slice(0, 24)})`]) {
    path += `/${part}`;
    await files.mkdir(path).catch(() => {});
  }
  return path;
}

/** The saved answer for a program, without asking. Null: there is none. */
export async function emulatedAnswer(digest: string): Promise<EmulatedAccess | "never" | null> {
  const saved = await savedAnswers(digest);
  if (saved.some(({ value }) => value === "never")) return "never";
  return saved.some(({ access }) => access === "files") ? "files" : (saved[0]?.access ?? null);
}

/** The saved answers for a program, whatever it was called. */
async function savedAnswers(digest: string) {
  const all = await loadPermissions();
  return (["files", "own"] as const).flatMap((access) =>
    all
      .filter(({ appId }) => appId.startsWith(emulatedKey(access, digest, "")))
      .map(({ appId, value }) => ({ appId, value, access })),
  );
}

/** Lets a program that changed its own file while it ran keep its answer.
 *  `from` is null for one that came with Yore, and `gone` says that nothing is
 *  left of what it was. An answer that was taken back meanwhile stays so. */
export async function carryAnswer(
  access: EmulatedAccess,
  from: string | null,
  to: string,
  name: string,
  gone: boolean,
): Promise<void> {
  if ((await emulatedAnswer(to)) !== null) return;
  if (from !== null) {
    if ((await emulatedAnswer(from)) !== access) return;
    if (gone) for (const { appId } of await savedAnswers(from)) await setPermission(appId, "ask");
  }
  await setPermission(emulatedKey(access, to, name), "always");
}

async function askAccess({
  name,
  path,
  folder: own,
  native = false,
}: EmulatedProgram): Promise<EmulatedAccess | null> {
  const { openDialog } = await import("./dialog/internal/open-dialog.ts");
  const { Box, Text: TextLabel } = await import("../gui/toolkit.ts");
  const answer = await openDialog({
    mode: "custom",
    title: `Run “${name}”?`,
    body: new Box()
      .child(
        new TextLabel(
          (own ? "Run: only the folder it is in" : "Run: only a new folder of its own") +
            (native ? ", no network, no sound." : ", no network."),
        ),
      )
      .child(
        new TextLabel(
          native
            ? "Run with My Files: everything you can do. Only for programs you trust."
            : "Run with My Files: your home folder, the clipboard, the network, and chat as you. " +
                "Only for programs you trust.",
        ).mT(8),
      )
      .child(new TextLabel(path).wordBreak("break-word").mT(8)),
    // Nothing is chosen: an Enter typed as it appears answers nothing.
    defaultButton: "none",
    grants: true,
    okLabel: "Run",
    extraButtons: [{ label: "Run with My Files", value: "files" }],
  });
  return answer === true ? "own" : answer === "files" ? "files" : null;
}

const asking = new Map<string, Promise<EmulatedAccess | null>>();

/**
 * What the program may have, asking the user the first time. Null: the user
 * said Cancel. A saved Never throws, with what to tell the user.
 */
export async function emulatedAccess(
  program: EmulatedProgram,
  ask = askAccess,
): Promise<EmulatedAccess | null> {
  const { digest, name } = program;
  const saved = await emulatedAnswer(digest);
  if (saved === "never")
    throw new PermissionError(
      `You chose never to run “${name}”. Settings ▸ Security changes that.`,
    );
  if (saved) return saved;
  let answer = asking.get(digest);
  if (!answer) {
    answer = ask(program)
      .then(async (access) => {
        if (access) await setPermission(emulatedKey(access, digest, name), "always");
        return access;
      })
      .finally(() => asking.delete(digest));
    asking.set(digest, answer);
  }
  return answer;
}

/** A network for a program that has none: every connection is refused. */
export function refuseNetwork(): Promise<never> {
  return Promise.reject(new YoreError("this program has no network", "ECONNREFUSED"));
}

/** A key press, as far as pasting goes. */
export interface KeyPress {
  readonly key: string;
  readonly ctrl: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

/** How long after the user's last key or click a copy may still be theirs. */
const COPY_MS = 2000;

/**
 * The clipboard of a program with only its own folder. It gets the text when
 * the user pastes with the keyboard in its window, and may set the clipboard
 * just after a key or click there; what a menu of its own does cannot be told
 * from here, so its Paste gives what was last copied or pasted in it.
 */
export class OwnClipboard {
  #touched = -Infinity;

  /** The user pressed a key or a button in one of its windows. */
  touched(): void {
    this.#touched = performance.now();
  }

  /** Whether this key press pastes. */
  static pastes(key: KeyPress): boolean {
    if (key.alt) return false;
    if (key.key === "Insert") return key.shift && !key.ctrl && !key.meta;
    return (key.ctrl || key.meta) && key.key.toLowerCase() === "v";
  }

  mayCopy(): boolean {
    return performance.now() - this.#touched < COPY_MS;
  }
}
