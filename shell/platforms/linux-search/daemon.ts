// `yore-search`: keeps the words of the user's files, so that Filer finds a
// file by what is in it. Off until the user says yes. The files are read in
// another process (reader.ts); this one keeps the list and answers.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { cpus, loadavg } from "node:os";
import { join, relative } from "node:path";
import {
  connectDBus,
  sessionBusAddress,
  systemBusAddress,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { replaceFile } from "../../../sdk/platform/native/linux/kept-file.ts";
import { followOnBattery } from "../../../sdk/platform/native/linux/power.ts";
import {
  searchSwitchFile,
  serveTextIndex,
} from "../../../sdk/platform/native/linux/text-index-bus.ts";
import type { XdgFolders } from "../../../sdk/platform/native/linux/xdg.ts";
import type { TextHit } from "../../../sdk/platform/text-index.ts";
import { wordsAround } from "./around.ts";
import { createIndexer, type Indexer } from "./indexer.ts";
import { createReader, type Reader } from "./reader.ts";
import { walkFiles } from "./walk.ts";
import { deleteWords, openWordsDb, wordsIn, type WordsDb } from "./words-db.ts";

const IDLE_MS = 60_000;
/** Asking again and again, as it is typed, looks for changes only so often. */
const LOOKS_EACH_MS = 20_000;
const MOST_HITS = 500;
/** How long it waits to hear whether it runs on battery. */
const BATTERY_MS = 2000;
/** How long the files that are found are read again to show their words. */
const SHOWS_MS = 400;
/** Of ten seconds, how much of the time a program had to wait for a processor. */
const BUSY = 20;

/** How long a disk or a server may take to say where a folder really is. */
const PLACE_MS = 2000;

/** Whether others want the processors more. */
export function isBusy(pressure: string | null, load: number, processors: number): boolean {
  const waited = /^some avg10=([\d.]+)/m.exec(pressure ?? "")?.[1];
  // (A kernel that does not measure it has at least the load.)
  return waited === undefined ? load > processors : Number(waited) > BUSY;
}

const pressure = (): string | null => {
  try {
    return readFileSync("/proc/pressure/cpu", "utf8");
  } catch {
    return null;
  }
};

const isWithin = (path: string, folder: string) =>
  path === folder || path.startsWith(folder === "/" ? "/" : `${folder}/`);

/** Looks up where a folder really is (`realpath`). Behind a server that is gone
 *  that never ends, and keeps a thread: it is given up after `ms`, and until it
 *  has ended neither that folder nor one in it is looked up again. */
export function createPlaces(
  look: (folder: string) => Promise<string> = realpath,
  ms = PLACE_MS,
): (folder: string) => Promise<string> {
  const asked = new Map<string, Promise<string>>();
  const late = new Set<string>();
  const noAnswer = (folder: string) => new Error(`${folder} does not answer`);
  return async (folder) => {
    if ([...late].some((one) => isWithin(folder, one))) throw noAnswer(folder);
    let answer = asked.get(folder);
    if (!answer) {
      answer = look(folder).finally(() => {
        asked.delete(folder);
        late.delete(folder);
      });
      asked.set(folder, answer);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const end = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        late.add(folder);
        reject(noAnswer(folder));
      }, ms);
    });
    try {
      return await Promise.race([answer, end]);
    } finally {
      clearTimeout(timer);
    }
  };
}

/** The words are kept by paths below `home` without a link in them, but `folder`
 *  may be reached by one (Home on the desktop is). `folder`: which of those are
 *  in it; `named`: the path there of a file that was found. Null: none are, or
 *  its server does not answer. */
export async function askedFolder(
  folder: string,
  home: string,
  placeOf = createPlaces(),
): Promise<{ folder: string; named(path: string): string } | null> {
  let real: string;
  let realHome: string;
  try {
    real = await placeOf(folder);
    realHome = await placeOf(home);
  } catch {
    return null;
  }
  const isInHome = isWithin(real, realHome);
  if (!isInHome && !isWithin(realHome, real)) return null;
  return {
    folder: isInHome ? join(home, relative(realHome, real)) : home,
    named: (path) => join(folder, relative(real, join(realHome, relative(home, path)))),
  };
}

export interface SearchOptions {
  readonly folders: XdgFolders;
  /** What runs `read` (reader.ts), shut in. */
  readonly reader: readonly string[];
  readonly ended: AbortSignal;
}

/** Runs until `ended` aborts, or there is nothing to do. */
export async function runSearch({ folders, reader: command, ended }: SearchOptions): Promise<void> {
  const file = searchSwitchFile(folders.config);
  const words = join(folders.cache, "yore/search/words.db");
  const { home } = folders;
  const placeOf = createPlaces();
  const bus = await connectDBus(sessionBusAddress());
  let served: Awaited<ReturnType<typeof serveTextIndex>> = null;
  let over = () => {};
  const isOver = new Promise<void>((done) => {
    over = done;
  });
  let calls = 0;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let open: { db: WordsDb; reader: Reader; indexer: Indexer } | null = null;
  const rest = () => {
    clearTimeout(idle);
    idle = calls || open?.indexer.isWorking() ? undefined : setTimeout(over, IDLE_MS);
  };
  const counted = async <T>(work: () => Promise<T>): Promise<T> => {
    calls++;
    rest();
    try {
      return await work();
    } finally {
      calls--;
      rest();
    }
  };

  let onBattery = false;
  let heard = () => {};
  const isHeard = new Promise<void>((done) => {
    heard = done;
    // (Who does not say is not waited for.)
    setTimeout(done, BATTERY_MS).unref();
  });
  const system = await connectDBus(systemBusAddress()).catch(() => null);
  const stopBattery = system
    ? followOnBattery(system, (on) => {
        onBattery = on;
        heard();
      })
    : () => {};

  /** Whether it can read no files at all, as far as was seen. */
  let isStuck = false;
  const stuck = (is: boolean) => {
    if (is === isStuck) return;
    isStuck = is;
    served?.changed();
  };
  const tryReader = () => {
    open?.reader.begin().catch(() => {
      if (open) stuck(true);
    });
  };
  let lookedAt = 0;
  /** On battery the folder is not even walked through, but once when it is
   *  switched on: then the user hears how much there is to read. */
  const look = (again = true, first = false) => {
    if (!open || (onBattery && !first) || (!again && Date.now() - lookedAt < LOOKS_EACH_MS)) return;
    lookedAt = Date.now();
    open.indexer
      .look()
      .then(() => {
        stuck(false);
      })
      .catch((error: unknown) => {
        console.error("[yore-search] the files are not read:", String(error));
        stuck(true);
      })
      .finally(rest);
    rest();
  };
  const begin = () => {
    if (open) return;
    const db = openWordsDb(words);
    const reader = createReader(command, home);
    open = {
      db,
      reader,
      indexer: createIndexer({
        db,
        reader,
        walk: () =>
          walkFiles(home, [
            join(home, "Library"),
            join(home, "Trash"),
            // What programs keep, also where these are no hidden folders.
            folders.config,
            folders.data,
            folders.cache,
          ]),
        waits: () =>
          onBattery
            ? "battery"
            : isBusy(pressure(), loadavg()[0] ?? 0, cpus().length)
              ? "busy"
              : "",
        changed: () => served?.changed(),
      }),
    };
  };
  const finish = () => {
    const was = open;
    open = null;
    was?.indexer.stop();
    was?.reader.close();
    was?.db.close();
  };

  try {
    if (system) await isHeard;
    if (existsSync(file)) begin();
    // (It was switched off, and ended before the list was gone.)
    else deleteWords(words);
    served = await serveTextIndex(bus, {
      state: () => ({
        isOn: open !== null,
        ...(open?.indexer.state() ?? { files: 0, left: 0, bytes: 0, waits: "" }),
        ...(open && isStuck ? { waits: "stuck" as const } : {}),
      }),
      find: (typed, folder, most) =>
        counted(async () => {
          const asked = await askedFolder(folder, home, placeOf);
          if (!open || !asked) return [];
          const paths = open.db.find(wordsIn(typed), asked.folder, Math.min(most, MOST_HITS));
          look(false);
          const { reader } = open;
          const until = Date.now() + SHOWS_MS;
          const hits: TextHit[] = [];
          for (const path of paths) {
            if (!existsSync(path)) continue;
            const text = Date.now() < until ? await shown(reader, path, until) : null;
            hits.push({
              path: asked.named(path),
              around: text === null ? "" : wordsAround(text, typed),
            });
          }
          return hits;
        }),
      switchOn: (on) =>
        counted(async () => {
          const wasOn = open !== null;
          const off = () => {
            rmSync(file, { force: true });
            finish();
            deleteWords(words);
          };
          try {
            if (!on) {
              off();
              return;
            }
            replaceFile(file, "");
            begin();
            await open?.reader.begin();
            stuck(false);
            look(true, true);
          } catch (error) {
            // (What was on stays so, with its list.)
            if (wasOn) stuck(true);
            else off();
            throw error;
          } finally {
            served?.changed();
          }
        }),
      look: () => {
        look();
      },
    });
    if (!served) throw new Error("Another yore-search runs in this session");
    // Who asks how it goes hears that it cannot read, too.
    tryReader();
    // (On, and its words are gone or old: a timer or a question says when.)
    rest();
    if (ended.aborted) over();
    ended.addEventListener("abort", over);
    await isOver;
  } finally {
    clearTimeout(idle);
    served?.stop();
    finish();
    stopBattery();
    system?.close();
    bus.close();
  }
}

/** A found file's text, if it is there in time. */
const shown = (reader: Reader, path: string, until: number): Promise<string | null> =>
  Promise.race([
    reader.read(path).catch(() => null),
    new Promise<null>((late) =>
      setTimeout(() => {
        late(null);
      }, until - Date.now()),
    ),
  ]);

/** `yore-search`. (`yore-search read` is `runReader`.) */
export async function main(folders: XdgFolders, reader: readonly string[]): Promise<void> {
  const ended = new AbortController();
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
    process.on(signal, () => {
      ended.abort();
    });
  let status = 0;
  try {
    await runSearch({ folders, reader, ended: ended.signal });
  } catch (error) {
    console.error("[yore-search]", error instanceof Error ? error.message : error);
    status = 1;
  }
  process.exit(status);
}
