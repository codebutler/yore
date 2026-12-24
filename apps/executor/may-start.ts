// Which Mac programs may start, and what they may have (sdk/system/emulated.ts).
// Every engine is started with a MacStart, and only `mayStart` and `browser`
// here make one. There are two kinds of Mac:
//
//   own    sees one folder, has no network, and gets the clipboard as the user
//          pastes. Nothing it loads can do harm, so nothing is asked in it.
//          The Browser is one, with the Mac disk as its folder: what is started
//          from there has that disk and no more.
//   files  has what the user has, without the Library (programView). The
//          programs Yore brings, known by their content, and those the user
//          chose "Run with My Files" for.
//
// The one check is before the start. A program's folder is taken into memory
// (TakenFolder), the code in it is what the question and the answer are about,
// and the engine gets the folder from there: nobody changes it between the check
// and the read. One that has no folder to itself gets a copy in one, and so
// does one with the user's files that lies on the Mac disk or on a neighbor's,
// where others write. Its System Folder is its own too (`profile`).
//
// Where the engine is a program of the computer's (`native`), it reads the
// folder itself, and nothing is taken into memory: `unchanged` says, just
// before the start, whether what is there is still what was asked about.

import {
  carryAnswer,
  codeDigest,
  contentDigest,
  emulatedAccess,
  emulatedAnswer,
  keptFolder,
  isPrivate,
  linksUp,
  TakenFolder,
  programPlace,
  programView,
  type CodeFile,
  type ContentPart,
  type DriveFiles,
  type EmulatedAccess,
  type ProgramPlace,
} from "../../sdk/system/emulated.ts";
import { folder as namedFolder } from "../../sdk/system/files.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import { isMacCode, isMacLibrary, readMacFile, type MacFile } from "./mac-code.ts";

/** What a Mac may be started with. */
export interface MacStart {
  readonly access: EmulatedAccess;
  /** The program. Null: the Browser. */
  readonly path: string | null;
  /** Where the Mac finds it. */
  readonly guestPath: string | null;
  /** The folders on the Mac's disk, by what they are called there, and all it is
   *  given of the files. */
  readonly mounts: <F extends DriveFiles>(
    files: F,
  ) => { prefix: string; rootDir: string; files: F }[];
  /** The name of what it keeps for itself (System Folder, preferences), by its
   *  content: no Mac with other content or access uses it. Null: the Browser's. */
  readonly profile: string | null;
  /** The program's folder, and whether all code in it is still what was asked
   *  about. Null: the Browser. */
  readonly folder: string | null;
  unchanged(): Promise<boolean>;
  /** The Mac is off and all it wrote is stored. A program that changed its own
   *  file keeps its answer, if nobody else changed it. */
  ended(): Promise<void>;
}

type Files = DriveFiles & {
  copy(from: string, to: string): Promise<unknown>;
  moveToTrash(path: string): Promise<unknown>;
};

export interface MacGate {
  /** Asks about the program when it has to. Null: the user said Cancel. */
  mayStart(path: string): Promise<MacStart | null>;
  browser(): MacStart;
}

/** Where the Mac's things are. */
export interface MacPlaces {
  /** The Mac disk. */
  readonly disk: () => string;
  /** The app's data, the Mac disk included. */
  readonly data: () => string;
  readonly home: () => string;
}

/** What is known of a program. */
interface Known {
  readonly digest: string;
  /** Whether it came with Yore. Then the digest is of it alone. */
  readonly ours: boolean;
  /** The digest of the code beside it. */
  readonly rest: string;
  /** The files it is made of, and those of all code: it, and what is beside it. */
  readonly main: readonly string[];
  readonly code: readonly string[];
}

/** A program's folder: as it was when it was taken, or as it is. */
interface ProgramFolder {
  readonly path: string;
  over<F extends DriveFiles>(disk: F): F;
}

/** What a Mac's folder is called on its disk. */
export const MAC_ROOT = "/yore";

const within = (path: string, dir: string) => path.startsWith(`${dir}/`);
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/"));

// A program that changed its own file while it ran keeps its System Folder, as
// it keeps its answer: by its new content, the name that was made from the old.
const PROFILES_KEY = "yore-executor-profiles";
const MAX_PROFILES = 200;
const profileName = (access: EmulatedAccess, digest: string) => `${access}-${digest.slice(0, 32)}`;
const isProfileName = (it: unknown) =>
  typeof it === "string" && /^(own|files)-[0-9a-f]{32}$/.test(it);
function keptProfiles(): [string, string][] {
  const kept = storage.getJson(PROFILES_KEY, []);
  return Array.isArray(kept)
    ? kept.filter(
        (it): it is [string, string] =>
          Array.isArray(it) && it.length === 2 && it.every(isProfileName),
      )
    : [];
}
const profileOf = (access: EmulatedAccess, digest: string): string => {
  const name = profileName(access, digest);
  return keptProfiles().find(([it]) => it === name)?.[1] ?? name;
};
/** `gone`: nothing is left of what it was. */
function keepProfile(access: EmulatedAccess, from: string, to: string, gone: boolean): void {
  const [before, name] = [profileName(access, from), profileName(access, to)];
  const others = keptProfiles().filter(([it]) => it !== name && !(gone && it === before));
  storage.setJson(PROFILES_KEY, [...others, [name, profileOf(access, from)]].slice(-MAX_PROFILES));
}

/** `bundled` gives the forks of the programs Yore brings. */
export function createMacGate(
  files: Files,
  places: MacPlaces,
  bundled: () => Promise<readonly (readonly ContentPart[])[]>,
  { native = false } = {},
): MacGate {
  let ours: Promise<ReadonlySet<string>> | null = null;
  const bundledDigests = (): Promise<ReadonlySet<string>> =>
    (ours ??= bundled()
      .then(async (all) => new Set(await Promise.all(all.map(contentDigest))))
      .catch((error: unknown) => {
        ours = null; // not fetched: asked about now, tried again later
        console.warn("[executor] the bundled programs could not be read:", error);
        return new Set<string>();
      }));

  const take = async (program: string, deep = true): Promise<ProgramFolder> => {
    const path = folderOf(program);
    if (native) return { path, over: (disk) => programView(disk, path) };
    return TakenFolder.take(programView(files, path), path, { deep, program });
  };
  const copies = () => `${places.data()}/Programs`;
  /** Where a program lies. */
  const placeOf = async (path: string): Promise<ProgramPlace> =>
    [copies(), `${places.data()}/Kept`].includes(folderOf(folderOf(path)))
      ? { folder: folderOf(path), isShared: false }
      : programPlace(path, places.disk());

  /** Whether neighbors or other computers write to the folder it is in. */
  const others = (path: string) =>
    (["shared", "sync"] as const).some((name) => {
      try {
        return within(path, namedFolder(name));
      } catch {
        return false; // not every platform has them
      }
    });

  /** The program (path "") and the code beside it: all that is in its own
   *  folder; in a shared one the libraries, since the programs there are asked
   *  about by themselves. */
  async function codeOf(from: DriveFiles, path: string, main: MacFile, own: boolean) {
    const code: (CodeFile & MacFile)[] = [{ ...main, path: "" }];
    const walk = async (dir: string, prefix: string, links: readonly string[]): Promise<void> => {
      for (const { name, type, linkTarget } of await from.list(dir).catch(() => [])) {
        // Every file counts by itself, whatever it is called and whatever else
        // it is a part of, the program included.
        if (typeof name !== "string" || `${dir}/${name}` === path) continue;
        if (type === "folder") {
          const on = typeof linkTarget === "string" ? [...links, dir] : links;
          if (own && (on === links || !(await linksUp(from, `${dir}/${name}`, on))))
            await walk(`${dir}/${name}`, `${prefix}${name}/`, on);
          continue;
        }
        const file = await readMacFile(from, `${dir}/${name}`).catch(() => null);
        if (file && (own ? isMacCode : isMacLibrary)(file.macType))
          code.push({ ...file, path: prefix + name });
      }
    };
    await walk(folderOf(path), "", []);
    return code;
  }

  /** Null: it is not a program. */
  async function known(from: DriveFiles, path: string, own: boolean): Promise<Known | null> {
    const main = await readMacFile(from, path).catch(() => null);
    if (!main || !isMacCode(main.macType) || isMacLibrary(main.macType)) return null;
    const code = await codeOf(from, path, main, own);
    const content = await contentDigest(main.parts);
    const isOurs = (await bundledDigests()).has(content);
    return {
      digest: isOurs ? content : await codeDigest(code),
      rest: native ? await codeDigest(code.slice(1)) : "",
      ours: isOurs,
      main: main.paths,
      code: [...new Set(code.flatMap(({ paths }) => paths))],
    };
  }
  const alone = (it: Known) => it.code.length === it.main.length;

  /** Copies the program into `folder`: at first all of its own folder (`own`), or
   *  it and its libraries, or one of Yore's by itself; later the code that is
   *  missing. */
  async function copyTo(
    folder: string,
    path: string,
    it: Known,
    own: string | null,
  ): Promise<void> {
    if (!it.ours && own && (await files.list(folder)).length === 0)
      for (const { name = "" } of await files.list(own))
        await files.copy(`${own}/${name}`, `${folder}/${name}`);
    for (const file of it.ours ? it.main : it.code) {
      const to = folder + file.slice(folderOf(path).length);
      if (await files.stat(to).catch(() => null)) continue;
      await files.mkdir(folderOf(to)).catch(() => {});
      await files.copy(file, to);
    }
  }

  async function started(
    access: EmulatedAccess,
    path: string,
    it: Known,
    folder: ProgramFolder,
    /** The digest of the file it was copied from, or its own. */
    original: string,
    /** Whether this is a copy, and the user's answer about another file. */
    copy: boolean,
  ): Promise<MacStart> {
    // One with the user's files is found among them, unless it has a folder that
    // is not.
    const inHome =
      access === "files" && within(folder.path, places.home()) && !(await isPrivate(folder.path));
    const prefix = access === "own" || inHome ? MAC_ROOT : "/program";
    /** What is there now, seen as it was when it was asked about. */
    const live = native ? folder.over(files) : files;
    return {
      access,
      path,
      guestPath: prefix + path.slice(inHome ? 0 : folder.path.length),
      mounts: (all) => {
        const held = folder.over(all);
        const program = { prefix, rootDir: folder.path, files: programView(held, folder.path) };
        if (access === "own") return [program];
        const home = { prefix: MAC_ROOT, rootDir: "/", files: programView(held, places.home()) };
        return inHome ? [home] : [home, program];
      },
      profile: profileOf(access, it.digest),
      folder: folder.path,
      unchanged: async () => (await known(live, path, true))?.digest === it.digest,
      async ended() {
        if (copy && access === "own") return; // asked about by the original
        // What was taken with what it wrote, and what is there.
        const mine = await known(folder.over(files), path, true);
        const there = await known((await take(path)).over(files), path, true);
        if (!mine || mine.ours || mine.digest !== there?.digest || mine.digest === it.digest)
          return;
        const before = it.ours ? null : it.digest;
        const gone = !copy || before !== original;
        // One of Yore's that changed starts anew once: it is another program now.
        if (before) keepProfile(access, before, mine.digest, gone);
        // Nobody can say who wrote what is there now. It was the program, unless
        // there is other code than its own, or others write there too.
        if (native && access === "files" && (mine.rest !== it.rest || others(path))) return;
        await carryAnswer(access, before, mine.digest, nameOf(path), gone);
      },
    };
  }

  /** Whether the copy `folder` is of a program called otherwise than `name`,
   *  though as far as the folder's own name goes the same. */
  async function isOthers(folder: string, name: string): Promise<boolean> {
    const there = await files.list(folder).catch(() => []);
    if (there.some((it) => it.name === name)) return false;
    for (const { name: other } of there)
      if (
        other?.slice(0, 16) === name.slice(0, 16) &&
        (await known(files, `${folder}/${other}`, false))
      )
        return true;
    return false;
  }

  async function mayStart(path: string): Promise<MacStart | null> {
    const name = nameOf(path);
    const { folder: own, isShared: theirs } = await placeOf(path);
    const taken = await take(path, own !== null);
    const folder = own && !theirs ? taken : null;
    const it = await known(taken.over(files), path, own !== null);
    if (!it) throw new Error(`“${name}” is not a Mac program.`);
    const { digest } = it;
    const access = it.ours
      ? "files"
      : await emulatedAccess({ system: "Mac", name, path, folder: folder && own, digest });
    if (!access) return null;

    if (access === "own") {
      if (folder) return started(access, path, it, folder, digest, false);
      const kept = await keptFolder(files, "executor", name, digest);
      await copyTo(kept, path, it, own);
      const copy = await take(`${kept}/${name}`);
      return started(access, `${kept}/${name}`, it, copy, digest, true);
    }
    const onDisk = path.startsWith(`${places.disk()}/`);
    if (folder && !onDisk && (alone(it) || !it.ours))
      return started(access, path, it, folder, digest, false);

    const base = `${copies()}/${name.slice(0, 16)} ${digest.slice(0, 12)}`;
    let kept = base;
    // The same program by another long name is there: that one keeps its copy.
    for (let n = 2; await isOthers(kept, name); n++) kept = `${base} ${String(n)}`;
    for (const dir of [places.data(), copies(), kept]) await files.mkdir(dir).catch(() => {});
    for (let tries = 0; tries < 2; tries++) {
      await copyTo(kept, path, it, own);
      const copy = await take(`${kept}/${name}`);
      const there = await known(copy.over(files), `${kept}/${name}`, true);
      const same = it.ours ? there?.ours && alone(there) : there?.digest === digest;
      if (there && (same || (await emulatedAnswer(there.digest)) === "files"))
        return started(access, `${kept}/${name}`, there, copy, digest, true);
      // Other code than was allowed: it is made anew. Documents stay.
      for (const file of there?.code ?? it.main.map((main) => `${kept}/${nameOf(main)}`))
        await files.moveToTrash(file).catch(() => {});
    }
    throw new Error(`“${name}” was changed while it was being copied. Try again.`);
  }

  return {
    mayStart,
    browser: () => ({
      access: "own",
      path: null,
      guestPath: null,
      mounts: (all) => [
        { prefix: MAC_ROOT, rootDir: places.disk(), files: programView(all, places.disk()) },
      ],
      profile: null,
      folder: null,
      unchanged: () => Promise.resolve(true),
      ended: () => Promise.resolve(),
    }),
  };
}
