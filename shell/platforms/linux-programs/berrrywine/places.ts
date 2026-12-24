// Windows programs in the system's Wine. Each has a place: a drive C: and a
// registry of its own, kept between runs, which no other program sees. It is
// the drive Wine makes (wine.ts) with the program's changes laid over it.
//
// What a program may reach is decided before it starts (berrrywine's
// may-start.ts) and is one of two things for good. "own": it runs in a sandbox
// with its place and one folder. "files": it runs as any program of the user's
// does, and only its drive C: is its own.
import { createHash, randomBytes } from "node:crypto";
import { closeSync, constants, mkdirSync, openSync, writeSync } from "node:fs";
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import type { XdgFolders } from "../../../../sdk/platform/native/linux/xdg.ts";
import { openSandbox } from "../../../../sdk/platform/native/linux/programs/bubblewrap.ts";
import {
  guestPrefix,
  guestUnit,
  roomyLimits,
  runningGuests,
  sessionEnvironment,
  startGuest,
  stopGuest,
  watchGuest,
  type GuestLimit,
} from "../../../../sdk/platform/native/linux/programs/guest-program.ts";
import { makeNamedPipe } from "../../../../sdk/platform/native/linux/programs/libc.ts";
import { entryId } from "../../../../sdk/platform/native/linux/programs/program-entries.ts";
import { childEnvironment } from "../../../../sdk/platform/native/linux/pty.ts";
import { openApartSocket } from "../../../../sdk/platform/native/linux/wayland/apart-socket.ts";
import type { WindowsCode } from "../../../../sdk/platform/native/linux/wine/code-files.ts";
import {
  DRIVE_C,
  dropCopies,
  REGISTRY_FILE,
  setUpDrive,
  type WindowsSetup,
} from "../../../../sdk/platform/native/linux/wine/drive.ts";
import { signal, type ReadSignal } from "../../../../sdk/std/signal.ts";
import { holdFolder, putInto } from "../shelf/held.ts";
import {
  agentCommand,
  complaint,
  loggedTo,
  PREFIX,
  request,
  runBeside,
  tail,
  USER,
  WineBase,
  wineEnvironment,
  type WineCommand,
} from "./wine.ts";

const APP = "berrrywine";
/** Where a sandboxed program finds its folder: its drive Z:. */
const FOLDER = "/folder";
const PIPE = "/run/user/yore/more";
/** A program that ends sooner than this, and not well, did not start. */
const STARTED_MS = 15_000;
/** How long a program that is asked to start in a running place has for it. */
const HANDED_MS = 1500;

export type Reach = "own" | "files";

/** A program in the Start menu of a place: what an installer put there. */
export interface MenuProgram {
  readonly id: string;
  readonly name: string;
  /** Its shortcut, on drive C:. */
  readonly shortcut: string;
  /** What it runs, as its windows are called. */
  readonly windowId: string;
  /** Its picture, a file in the place. */
  readonly icon: string | null;
}

/** What is written down of a place. */
export interface PlaceRecord {
  readonly name: string;
  /** The file it was made for. */
  readonly path: string;
  readonly folder: string;
  /** The folder is the program's alone. */
  readonly inOwnFolder: boolean;
  readonly reach: Reach;
  /** What the user was asked about; "" for one of the catalog's. */
  readonly digest: string;
  readonly args: string;
  readonly environment: Readonly<Record<string, string>>;
  /** Where it is started on its drive C:, for one that belongs there. */
  readonly onDrive: string | null;
  /** The base its changes lie over. */
  readonly base: string;
  /** A file for the registry waits to be read in. */
  readonly registry: boolean;
  readonly programs: readonly MenuProgram[];
  readonly icon: string | null;
  /** Its windows are X11's: some old games need that. */
  readonly x11: boolean;
}

export interface Place extends PlaceRecord {
  readonly id: string;
  /** Where it is kept. */
  readonly at: string;
}

export interface PlaceStart {
  readonly name: string;
  readonly path: string;
  /** The folder that is its own; null when it lies among other files. */
  readonly folder: string | null;
  readonly reach: Reach;
  readonly digest?: string;
  /** The libraries that lie beside it and belong to it. */
  readonly code: readonly WindowsCode[];
  /** Whether all code is still what the user was asked about. */
  unchanged(): Promise<boolean>;
  /** A place known by a name: one of the catalog's, or the help viewer. */
  readonly id?: string;
  readonly args?: string;
  readonly setup?: WindowsSetup;
  readonly environment?: Readonly<Record<string, string>>;
  readonly onDrive?: string;
}

export interface PlacesOptions {
  /** Where they are kept: a folder on a disk that knows permissions. */
  readonly folder: string;
  readonly folders: Pick<XdgFolders, "runtime" | "user">;
  /** The desktop learns what the windows of a place are called. */
  known(places: readonly Place[]): Promise<void>;
  /** Everything in the place has ended: what it installed is looked for. */
  installed(place: Place, base: string): Promise<Pick<PlaceRecord, "programs">>;
  /** The picture of a program that is new here. */
  picture(place: Place): Promise<string | null>;
  /** One ended at once, and this is why, as far as it is known. */
  failed(name: string, why: string): void;
  /** One was ended because it took too much. */
  exceeded(name: string, limit: GuestLimit): void;
  /** Keeps the app here while a program runs; returns the release. */
  stay(): () => void;
}

/** The words that start a file, by what it is. */
export function wineWords(path: string, args: string): string[] {
  const more = splitArguments(args);
  if (/\.msi$/i.test(path)) return ["msiexec", "/i", path, ...more];
  if (/\.hlp$/i.test(path)) return ["winhlp32", path, ...more];
  if (/\.scr$/i.test(path)) return [path, ...(more.length ? more : ["/s"])];
  return [path, ...more];
}

/** A command line in its words, as Windows programs split it. */
export function splitArguments(line: string): string[] {
  return [...line.matchAll(/(?:[^\s"]|"[^"]*"?)+/g)].map(([word]) => word.replaceAll('"', ""));
}

/** A path of the computer's on drive Z:, where all of them are. */
export const onDriveZ = (path: string) => `Z:${path.replaceAll("/", "\\")}`;

/** Where a program can write to and nobody was asked about: a sandboxed one
 *  that lies among other files sees those of its own as they are. */
const writes = (place: Place) =>
  place.reach === "own" && !place.inOwnFolder ? join(place.at, "folder") : place.folder;

const within = (folder: string, path: string) =>
  path === folder || path.startsWith(folder === "/" ? folder : `${folder}/`);

const isRecord = (value: unknown): value is PlaceRecord =>
  typeof value === "object" &&
  value !== null &&
  ["name", "path", "folder", "base"].every(
    (key) => typeof (value as Record<string, unknown>)[key] === "string",
  ) &&
  ["own", "files"].includes(String((value as Record<string, unknown>)["reach"])) &&
  Array.isArray((value as Record<string, unknown>)["programs"]);

/** What windows of a place's are called by: its id, or what it started. */
export const placeEntry = (place: string) => entryId(APP, place);
/** The same for a program of its Start menu. */
export const programEntry = (place: string, program: string) => entryId(APP, `${place}-${program}`);

export async function openPlaces(options: PlacesOptions) {
  const { folders } = options;
  await mkdir(options.folder, { recursive: true });
  // Without links: what a program writes to is opened, and none may be in its path.
  const folder = await realpath(options.folder);
  const top = join(folder, "places");
  await mkdir(top, { recursive: true });
  const base = new WineBase(folder);
  const ending = new AbortController();
  const places = signal<readonly Place[]>([]);
  const running = signal<ReadonlySet<string>>(new Set());
  /** Folders of programs that are about to start, or run. */
  const inUse = new Map<string, { readonly folder: string; readonly reach: Reach }>();
  const inside = (place: Place, name: string) => join(place.at, name);
  /** Written when a program starts, and gone once what it left is known. */
  const ran = (place: Place) => inside(place, "ran");

  const find = (id: string) => places.get().find((place) => place.id === id);
  const isRunning = (place: Pick<Place, "id">) => runningGuests(guestPrefix(placeEntry(place.id)));

  async function save(place: Place): Promise<Place> {
    const { id, at, ...record } = place;
    await mkdir(at, { recursive: true });
    const path = join(at, "place.json");
    await writeFile(`${path}.new`, JSON.stringify(record, null, 2));
    await rename(`${path}.new`, path);
    const others = places.get().filter((each) => each.id !== id);
    places.set([...others, place].sort((a, b) => a.name.localeCompare(b.name)));
    return place;
  }
  /** Tells the desktop, which may not mind if it cannot be told. */
  const tell = () =>
    options.known(places.get()).catch((error: unknown) => {
      console.warn(`[${APP}] the desktop does not know the programs:`, String(error));
    });

  /** What has run in a place has all ended. */
  async function ended(id: string): Promise<void> {
    const place = find(id);
    if (!place || isRunning(place).length) return;
    const found = await options.installed(place, join(folder, place.base));
    const now = find(id);
    if (now) await save({ ...now, ...found });
    await rm(ran(place), { force: true });
    await tell();
  }

  const follows = new Map<string, symbol>();
  /** Follows what runs in a place until it has ended. */
  function follow(place: Place, over: Promise<unknown>) {
    const mine = Symbol(place.id);
    follows.set(place.id, mine);
    running.set(new Set([...running.get(), place.id]));
    inUse.set(place.id, { folder: writes(place), reach: place.reach });
    const release = options.stay();
    void over
      .then(() => {
        // It was started again before this was seen to have ended.
        if (follows.get(place.id) !== mine) return undefined;
        inUse.delete(place.id);
        const left = new Set(running.get());
        left.delete(place.id);
        running.set(left);
        return ending.signal.aborted ? undefined : ended(place.id);
      })
      .catch((error: unknown) => {
        console.warn(`[${APP}] what ${place.name} installed is not known:`, error);
      })
      .finally(release);
  }

  for (const id of await readdir(top)) {
    const at = join(top, id);
    const text = await readFile(join(at, "place.json"), "utf8").catch(() => null);
    if (text === null) continue;
    try {
      const record: unknown = JSON.parse(text);
      if (isRecord(record)) places.set([...places.get(), { ...record, id, at }]);
    } catch {
      console.warn(`[${APP}] ${at} cannot be read`);
    }
  }
  places.set([...places.get()].sort((a, b) => a.name.localeCompare(b.name)));
  for (const place of places.get()) {
    const [unit] = isRunning(place);
    // One an earlier run of the app started, or did not see the end of.
    if (unit) follow(place, watchGuest(unit, ending.signal));
    else if (await stat(ran(place)).catch(() => null)) await ended(place.id);
  }

  /** The place for a program, made if it has none. */
  async function placeFor(start: PlaceStart, key: string): Promise<Place> {
    const { name, path, reach, digest = "", args = "" } = start;
    const inOwnFolder = start.folder !== null;
    const own = places
      .get()
      .filter((it) => it.reach === reach && it.inOwnFolder === inOwnFolder && it.digest !== "");
    const same = own.filter((it) => it.digest === digest);
    /** Its folder was moved here, with it. */
    const moved = async () => {
      for (const it of same)
        if (!isRunning(it).length && !(await stat(it.path).catch(() => null))) return it;
      return undefined;
    };
    // Another version of a program in its own folder goes on with what it has.
    const known =
      start.id !== undefined
        ? find(start.id)
        : inOwnFolder
          ? (own.find((it) => it.path === path) ?? (await moved()))
          : same[0];
    const about = {
      name,
      path,
      folder: start.folder ?? dirname(path),
      inOwnFolder,
      reach,
      digest,
      args,
      environment: start.environment ?? {},
      onDrive: start.onDrive ?? null,
    };
    if (known) return isRunning(known).length ? known : save({ ...known, ...about });
    const mark = createHash("sha256").update(inOwnFolder ? `${digest} ${path}` : digest);
    const id = start.id ?? `${reach}-${mark.digest("hex").slice(0, 16)}`;
    const at = join(top, id);
    const [changes, drive] = [join(at, "changes"), join(at, "drive")];
    await rm(at, { recursive: true, force: true });
    for (const each of [changes, drive, join(at, "work"), join(at, "folder")])
      await mkdir(each, { recursive: true });
    const devices = join(changes, "dosdevices");
    await mkdir(devices, { recursive: true });
    if (reach === "own") await symlink(FOLDER, join(devices, "z:"));
    else {
      // Its Documents are the user's.
      const own = join(changes, DRIVE_C, "users", USER);
      await mkdir(own, { recursive: true });
      const { documents, downloads, music, pictures, movies } = folders.user;
      for (const [link, to] of Object.entries({
        Documents: documents,
        Downloads: downloads,
        Music: music,
        Pictures: pictures,
        Videos: movies,
      }))
        await symlink(to, join(own, link));
    }
    const registry = start.setup
      ? await setUpDrive(
          changes,
          join(folder, key),
          reach === "own" ? FOLDER : about.folder,
          start.setup,
        )
      : false;
    const place = await save({
      ...about,
      id,
      at,
      base: key,
      registry,
      programs: [],
      icon: null,
      x11: false,
    });
    return save({ ...place, icon: await options.picture(place).catch(() => null) });
  }

  /** Brings a place to the base of the Wine that is installed now. */
  async function upToDate(place: Place, key: string): Promise<Place> {
    if (place.base === key) return place;
    const [now, changes] = [join(folder, key), inside(place, "changes")];
    const { code, said } = await runBeside(
      placeEntry(place.id),
      openSandbox(
        {
          folder: "/",
          folders: [],
          layers: [{ base: now, changes, work: inside(place, "work"), to: PREFIX }],
          environment: wineEnvironment(PREFIX),
          traces: true,
        },
        ["bash", "-c", "wineboot -u && wineserver -w"],
      ),
      inside(place, "log"),
    );
    if (code !== 0) throw new Error(`Couldn’t update it for the new Wine. ${said}`);
    await dropCopies(changes, now);
    const done = await save({ ...place, base: key });
    await base.dropOthers(new Set([key, ...places.get().map((each) => each.base)]));
    return done;
  }

  /** The command and its open files for a program in its sandbox. */
  function apart(place: Place, entry: string, shown: readonly string[], command: WineCommand) {
    const { runtime } = folders;
    const display = process.env["WAYLAND_DISPLAY"];
    if (!runtime || !display) throw new Error("There is no session to show its windows in.");
    const name = randomBytes(4).toString("hex");
    const sockets = join(runtime, "yore", APP);
    mkdirSync(sockets, { recursive: true, mode: 0o700 });
    const socket = join(sockets, name);
    const wayland = openApartSocket(
      isAbsolute(display) ? display : join(runtime, display),
      socket,
      {
        app: entry,
        instance: name,
      },
    );
    const sandbox = openSandbox(
      {
        folder: FOLDER,
        folders: [
          {
            // Another program may write where this one's folder is.
            from: () =>
              holdFolder(place.inOwnFolder ? place.folder : inside(place, "folder"), folder),
            to: FOLDER,
            writable: true,
          },
          ...shown.map((name) => ({ from: join(place.folder, name), to: `${FOLDER}/${name}` })),
          { from: inside(place, "more"), to: PIPE, writable: true },
        ],
        layers: [
          {
            base: join(folder, place.base),
            changes: inside(place, "changes"),
            work: inside(place, "work"),
            to: PREFIX,
          },
        ],
        environment: { ...wineEnvironment(PREFIX), ...place.environment },
        wayland,
        traces: true,
      },
      agentCommand(PIPE, place.registry ? REGISTRY_FILE : "", command),
    );
    return {
      command: sandbox.command,
      files: sandbox.files,
      environment: sessionEnvironment(),
      close: () => {
        sandbox.close();
      },
      over: () => rm(socket, { force: true }),
    };
  }

  /** The same for one that runs as the user's programs do. */
  function amongAll(place: Place, command: WineCommand) {
    const drive = inside(place, "drive");
    const environment = childEnvironment(process.env, {
      ...wineEnvironment(drive),
      ...place.environment,
    });
    if (!place.x11) delete environment["DISPLAY"];
    return {
      command: [
        // For nothing but to lay the changes over the base.
        "bwrap",
        "--dev-bind",
        "/",
        "/",
        "--overlay-src",
        join(folder, place.base),
        "--overlay",
        inside(place, "changes"),
        inside(place, "work"),
        drive,
        "--",
        ...agentCommand(inside(place, "more"), place.registry ? REGISTRY_FILE : "", command),
      ],
      files: [],
      environment,
      close: () => {},
      over: () => Promise.resolve(),
    };
  }

  /** Has the agent of a running place start `command`; whether it did. */
  async function handOver(place: Place, command: WineCommand): Promise<boolean> {
    const bytes = request(command);
    if (bytes.length > 4096) throw new Error("That is too long a command.");
    try {
      const pipe = openSync(inside(place, "more"), constants.O_WRONLY | constants.O_NONBLOCK);
      try {
        writeSync(pipe, bytes);
      } finally {
        closeSync(pipe);
      }
    } catch {
      return false;
    }
    // It may have been about to end.
    await new Promise((resolve) => setTimeout(resolve, HANDED_MS));
    return isRunning(place).length > 0;
  }

  /** Runs a command in a place. `shown`: files beside the program that it is
   *  shown, where it does not see its whole folder. `entry`: what the desktop
   *  has the name and the picture of its windows from. */
  async function run(
    place: Place,
    { name, entry }: { readonly name: string; readonly entry: string },
    shown: readonly string[],
    command: WineCommand,
  ): Promise<void> {
    if (isRunning(place).length) {
      if (await handOver(place, command)) return;
      for (const unit of isRunning(place)) await watchGuest(unit);
    }
    await rm(inside(place, "more"), { force: true });
    makeNamedPipe(inside(place, "more"));
    await tell();
    const log = inside(place, "log");
    const guest =
      place.reach === "own" ? apart(place, entry, shown, command) : amongAll(place, command);
    const began = performance.now();
    try {
      await writeFile(ran(place), "");
      const { ended: over } = await startGuest({
        unit: guestUnit(placeEntry(place.id)),
        description: name,
        command: loggedTo(log, guest.command),
        folder: "/",
        environment: guest.environment,
        files: guest.files,
        limits: roomyLimits(),
      });
      follow(
        place,
        over.then(async ({ code: result, limit }) => {
          await guest.over();
          if (ending.signal.aborted) return;
          if (limit) {
            options.exceeded(name, limit);
            return;
          }
          if (!result || performance.now() - began > STARTED_MS) return;
          const why = complaint(await tail(log));
          if (why) options.failed(name, why);
        }),
      );
      if (place.registry) await save({ ...(find(place.id) ?? place), registry: false });
    } catch (error) {
      await guest.over();
      throw error;
    } finally {
      guest.close();
    }
  }

  /** A program that runs apart can write to its folder. While it does, no
   *  other that may do more is started from there, or the other way round. */
  async function claim(place: Place): Promise<void> {
    const { id, reach } = place;
    const path = writes(place);
    const real = await realpath(path).catch(() => path);
    for (const [other, { folder: used, reach: has }] of inUse) {
      if (other === id || has === reach) continue;
      const there = await realpath(used).catch(() => used);
      if (within(real, there) || within(there, real))
        throw new Error(
          `Quit ${find(other)?.name ?? "the other program from this folder"} first. Both use the same folder.`,
        );
    }
    inUse.set(id, { folder: path, reach });
  }

  /** Puts a file where the running programs of a place find it. */
  async function lend(place: Place, path: string): Promise<string> {
    const name = basename(path);
    await putInto(inside(place, "folder"), name, path, inside(place, "lent"));
    return `Z:\\${name}`;
  }

  return {
    places: places as ReadSignal<readonly Place[]>,
    running: running as ReadSignal<ReadonlySet<string>>,
    find,
    /** Starts a program; resolves once it runs. */
    async start(start: PlaceStart, progress: (doing: string) => void): Promise<void> {
      const key = await base.make(progress);
      progress("Starting…");
      let place = await placeFor(start, key);
      if (!isRunning(place).length) place = await upToDate(place, key);
      const started = running.get().has(place.id);
      await claim(place);
      try {
        if (!(await start.unchanged()))
          throw new Error("Something changed in its folder just now. Start it again.");
        let file: string;
        if (place.onDrive !== null) file = place.onDrive;
        else if (place.reach === "files") file = onDriveZ(start.path);
        else if (start.id !== undefined) file = await lend(place, start.path);
        else file = `Z:\\${basename(place.path)}`;
        const own = place.reach === "own";
        // Among other files, it and its libraries are all it is shown.
        const isAmong = own && !place.inOwnFolder && start.id === undefined;
        const shown = [basename(place.path), ...start.code.map(({ path }) => path)];
        const as = { name: start.name, entry: placeEntry(place.id) };
        await run(place, as, isAmong ? shown : [], {
          folder:
            place.onDrive !== null
              ? join(own ? PREFIX : inside(place, "drive"), DRIVE_C)
              : own
                ? FOLDER
                : place.folder,
          words: wineWords(file, start.args ?? ""),
        });
      } catch (error) {
        if (!started && !isRunning(place).length) inUse.delete(place.id);
        throw error;
      }
    },
    /** Starts something that is in a place already: a program of its Start
     *  menu, or one of Wine's own. */
    async open(
      id: string,
      what: { readonly program: string } | { readonly wine: "winecfg" | "uninstaller" },
      progress: (doing: string) => void,
    ): Promise<void> {
      const known = find(id);
      if (!known) throw new Error("It is not here any more.");
      let place = known;
      let words: string[];
      let as = { name: known.name, entry: placeEntry(id) };
      if ("wine" in what) words = [what.wine];
      else {
        const program = known.programs.find((it) => it.id === what.program);
        if (!program) throw new Error("It is not installed any more.");
        words = ["start", "/wait", program.shortcut];
        as = { name: program.name, entry: programEntry(id, program.id) };
      }
      const key = await base.make(progress);
      progress("Starting…");
      if (!isRunning(place).length) place = await upToDate(place, key);
      const started = running.get().has(id);
      // The folder of an installer may have been thrown away since.
      if (place.reach === "own" && !(await stat(place.folder).catch(() => null)))
        place = { ...place, inOwnFolder: false };
      try {
        await claim(place);
        await run(place, as, [], {
          folder: join(place.reach === "own" ? PREFIX : inside(place, "drive"), DRIVE_C),
          words,
        });
      } catch (error) {
        if (!started && !isRunning(place).length) inUse.delete(id);
        throw error;
      }
    },
    async setX11(id: string, on: boolean): Promise<void> {
      const place = find(id);
      if (place?.reach === "files") await save({ ...place, x11: on });
    },
    async stop(id: string): Promise<void> {
      for (const unit of isRunning({ id })) await stopGuest(unit);
    },
    /** Ends what runs in a place, forgets it, and says where its folder is:
     *  that can be thrown away then. */
    async release(id: string): Promise<string | null> {
      const place = find(id);
      if (!place) return null;
      await this.stop(id);
      // The kernel leaves a folder in there that nobody may open.
      const work = inside(place, "work");
      for (const name of await readdir(work).catch(() => []))
        await chmod(join(work, name), 0o700).catch(() => {});
      await rm(work, { recursive: true, force: true });
      await rm(inside(place, "more"), { force: true });
      places.set(places.get().filter((each) => each.id !== id));
      await tell();
      return place.at;
    },
    dispose() {
      ending.abort();
    },
  };
}

export type Places = Awaited<ReturnType<typeof openPlaces>>;
