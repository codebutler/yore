// Updates as a program of the user's sees them (`SystemUpdatesHost`): what
// waits, looked up without root in a copy of pacman's databases, as Arch's own
// `checkupdates` does (the system's are only ever synchronized together with
// an update), and the update itself, which `yore-updates` runs.
//
// What was found is kept in the user's cache, for every program of theirs.
import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from "node:fs";
import { release } from "node:os";
import { join } from "node:path";
import type {
  PackageChange,
  SystemUpdatesHost,
  SystemUpdatesState,
  UpdateRun,
  WayBack,
} from "../../system-updates.ts";
import { DBusError, type DBusConnection } from "./dbus/connection.ts";
import { askDesktop, desktopPid } from "./desktop-bus.ts";
import {
  earlierAddress,
  hasPackage,
  installedVersion,
  offeredPackage,
  passedOver,
  previousPackage,
  KEPT_FOLDER,
  OFFER_FORMAT,
  YORE_PACKAGE,
} from "./kept-packages.ts";
import {
  PACMAN_ENVIRONMENT,
  PRINT_FORMAT,
  PROCEED,
  readChanges,
  signatureRefused,
  wasShown,
} from "./pacman.ts";
import { openUpdatesService, UPDATES_ERROR } from "./updates-bus.ts";

const DATABASE = "/var/lib/pacman";
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** Packages come and go by the dozen: counted once they are done. */
const SETTLE_MS = 2000;
/** How long a server may take to say whether it has a file. */
const ASK_MS = 15_000;
/** A look at the servers that takes longer has hung, or was ended. */
const CHECK_MS = 5 * 60_000;

/** What a look found, as it is kept (`found.json`). */
export interface Found {
  readonly checked: number;
  readonly error: string;
  readonly waiting: readonly PackageChange[];
  readonly wayBack: WayBack | null;
}

function readWayBack(value: unknown): WayBack | null {
  if (typeof value !== "object" || value === null) return null;
  const { version, from, older, size } = value as Readonly<Record<string, unknown>>;
  if (typeof version !== "string" || typeof size !== "number") return null;
  return from === "here" || from === "repository" || from === "nowhere"
    ? { version, from, older: typeof older === "string" ? older : null, size }
    : null;
}

export function readFound(text: string): Found | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { checked, error, waiting, wayBack } = value as Readonly<Record<string, unknown>>;
  if (typeof checked !== "number" || typeof error !== "string" || !Array.isArray(waiting))
    return null;
  return {
    checked,
    error,
    wayBack: readWayBack(wayBack),
    waiting: waiting.flatMap((each: unknown): PackageChange[] => {
      if (typeof each !== "object" || each === null) return [];
      const { name, version, from, size } = each as Readonly<Record<string, unknown>>;
      if (typeof name !== "string" || typeof version !== "string") return [];
      return [
        {
          name,
          version,
          from: typeof from === "string" ? from : null,
          size: typeof size === "number" ? size : 0,
        },
      ];
    }),
  };
}

/** What a count that began when `known` was found leaves to keep: `next`, or null
 *  when that is no news. It is "overtaken" when something else was found by its
 *  end (`now`): that is newer, and is not written over. */
export function counted(known: Found, now: Found | null, next: Found): Found | "overtaken" | null {
  // (What is only read again from its file is another object, and no news.)
  if (JSON.stringify(now) !== JSON.stringify(known)) return "overtaken";
  const same = (["waiting", "wayBack"] as const).every(
    (part) => JSON.stringify(next[part]) === JSON.stringify(known[part]),
  );
  return same ? null : next;
}

/** Runs `work` one at a time: wanted while it still runs, it calls `again` once,
 *  at its end. */
export function oneAtATime(work: () => Promise<void>, again: () => void): () => Promise<void> {
  let running = false;
  let wanted = false;
  return async () => {
    if (running) {
      wanted = true;
      return;
    }
    running = true;
    try {
      await work();
    } finally {
      running = false;
      if (wanted) {
        wanted = false;
        again();
      }
    }
  };
}

/** Whether the kernel that runs was taken away by an update: it can load no
 *  more modules, so a drive or a card plugged in now may not work. */
export function kernelReplaced(running: string, modules = "/usr/lib/modules"): boolean {
  let kernels: string[];
  try {
    kernels = readdirSync(modules).filter((name) => existsSync(join(modules, name, "modules.dep")));
  } catch {
    return false;
  }
  return kernels.length > 0 && !kernels.includes(running);
}

/** Whether process `pid` runs a program that has been replaced since. */
export function programReplaced(pid: number, processes = "/proc"): boolean {
  try {
    return readlinkSync(join(processes, String(pid), "exe")).endsWith(" (deleted)");
  } catch {
    return false;
  }
}

/** Why the service did not do what it was asked, in words for the user: its
 *  own, or for what the bus itself says, that it could not be reached. */
export function serviceError(error: unknown): Error {
  if (!(error instanceof DBusError))
    return error instanceof Error ? error : new Error(String(error));
  if (error.code.startsWith(UPDATES_ERROR)) return error;
  console.warn("[updates] the update service:", error.code, error.message);
  return new Error("Couldn't reach Yore's update service. Nothing was changed.");
}

interface Ran {
  readonly status: number;
  readonly out: string;
  readonly err: string;
}

const run = (command: string, args: readonly string[]) =>
  new Promise<Ran>((resolve) => {
    execFile(
      command,
      args,
      {
        env: { ...PACMAN_ENVIRONMENT },
        timeout: CHECK_MS,
        maxBuffer: 1 << 26,
      },
      (error, out, err) => {
        const status = !error ? 0 : typeof error.code === "number" ? error.code : -1;
        resolve({ status, out, err: err || (error && status < 0 ? error.message : "") });
      },
      // It asks nothing here, and must not wait for an answer.
    ).stdin?.end();
  });

/** What a server says of a file that is not there. Any other refusal may be of
 *  who asks, or how often. */
const GONE: readonly number[] = [404, 410];

/** Whether the package at `address` can be had with its signature, and its size;
 *  rejects when the server gave no answer to that, or cannot be asked. */
export async function servedPackage(
  address: string,
  ask: (address: string) => Promise<Response> = (each) =>
    fetch(each, { method: "HEAD", signal: AbortSignal.timeout(ASK_MS) }),
): Promise<{ readonly size: number } | null> {
  if (!/^https?:/.test(address)) throw new Error(`${address} is on no web server`);
  const answers = await Promise.all([ask(address), ask(`${address}.sig`)]);
  if (answers.some(({ status }) => GONE.includes(status))) return null;
  const refused = answers.find(({ ok }) => !ok);
  if (refused) throw new Error(`The server answered ${String(refused.status)}`);
  return { size: Number(answers[0].headers.get("content-length")) || 0 };
}

/** `run`, with the size of the earlier Yore while that is downloaded again:
 *  pacman says none, and the look for it did. */
export function sized(run: UpdateRun | null, wayBack: WayBack | null): UpdateRun | null {
  if (run?.phase !== "downloading" || run.total || !wayBack?.size) return run;
  if (!run.step.startsWith(`downloading ${YORE_PACKAGE}-${wayBack.version}-`)) return run;
  return { ...run, done: Math.min(run.done, wayBack.size), total: wayBack.size };
}

/** Null where there is no pacman. */
export function linuxUpdates(options: {
  system(): Promise<DBusConnection>;
  session(): Promise<DBusConnection>;
  /** The user's cache (`$XDG_CACHE_HOME`). */
  readonly cache: string;
  /** Looks for updates by itself, once a day. */
  readonly daily: boolean;
}): (SystemUpdatesHost & { dispose(): void }) | null {
  if (!existsSync("/usr/bin/pacman") || !existsSync(join(DATABASE, "local"))) return null;
  const folder = join(options.cache, "yore/updates");
  const file = join(folder, "found.json");
  const listeners = new Set<() => void>();
  const watchers: FSWatcher[] = [];
  let ended = false;

  let found: Found | null = null;
  let checking = false;
  let installed: string | null = null;
  let previous: string | null = null;
  let past: string | null = null;
  let restart: SystemUpdatesState["restart"] = "none";
  let running: UpdateRun | null = null;
  /** What this program began, by the user's leave: these packages. */
  let agreed: readonly PackageChange[] | null = null;
  let state: SystemUpdatesState;

  const changed = () => {
    state = {
      checked: found?.checked || null,
      checking,
      checkError: found?.error ?? "",
      waiting: found?.waiting ?? [],
      passedOver: past,
      run: sized(running, found?.wayBack ?? null),
      installed,
      previous,
      wayBack: found?.wayBack?.version === installed ? found.wayBack : null,
      restart,
    };
    if (!ended) for (const listener of listeners) listener();
  };

  const readKept = () => {
    installed = installedVersion(DATABASE);
    past = passedOver(installed);
    previous = previousPackage(installed)?.version ?? null;
    try {
      found = readFound(readFileSync(file, "utf8")) ?? found;
    } catch {
      // Nothing was looked up yet.
    }
  };
  const lookAtRestart = async () => {
    // On another desktop there is none of ours to start again.
    const desktop = await options
      .session()
      .then(desktopPid)
      .catch(() => 0);
    restart = kernelReplaced(release())
      ? "computer"
      : desktop && programReplaced(desktop)
        ? "desktop"
        : "none";
    changed();
  };

  const keep = (next: Found) => {
    found = next;
    writeFileSync(`${file}.new`, JSON.stringify(next));
    renameSync(`${file}.new`, file);
  };
  /** What an update would change now, by the copy of the databases. */
  const count = async (): Promise<readonly PackageChange[]> => {
    const own = ["--dbpath", folder, "--logfile", "/dev/null"];
    const outdated = await run("pacman", ["-Qu", ...own]);
    // Nothing is out of date: it ends with 1, and says nothing.
    if (outdated.status !== 0 && outdated.err.includes("error: "))
      throw new Error(outdated.err.trim());
    const ignored = past && outdated.out.includes(` -> ${past}\n`) ? [YORE_PACKAGE] : [];
    const printed = await run("pacman", [
      "-Su",
      "--print",
      "--print-format",
      PRINT_FORMAT,
      ...ignored.map((name) => `--ignore=${name}`),
      ...own,
    ]);
    if (printed.status === 0) return readChanges(printed.out, outdated.out);
    // It could not work out all of it (a dependency that is not there): the
    // update itself will say why. What is out of date is known all the same.
    return outdated.out.split("\n").flatMap((line): PackageChange[] => {
      const [, name, from, version] = /^(\S+) (\S+) -> (\S+)$/.exec(line) ?? [];
      return name && from && version && !ignored.includes(name)
        ? [{ name, version, from, size: 0 }]
        : [];
    });
  };

  const caches = run("pacman-conf", ["CacheDir"]).then(({ out }) =>
    out.split("\n").filter(Boolean),
  );
  /** What there will be to go back to after `waiting`. */
  const wayBack = async (waiting: readonly PackageChange[]): Promise<WayBack | null> => {
    const version = installed;
    if (!version || !waiting.some(({ name }) => name === YORE_PACKAGE)) return null;
    if (hasPackage(version, [KEPT_FOLDER, ...(await caches)]))
      return { version, from: "here", older: null, size: 0 };
    // (Of a package in its cache pacman would name that file.)
    const own = ["--dbpath", folder, "--logfile", "/dev/null", "--cachedir", folder];
    const { out } = await run("pacman", [
      "-Sdd",
      "--print",
      "--print-format",
      OFFER_FORMAT,
      ...own,
      YORE_PACKAGE,
    ]);
    const offered = offeredPackage(out);
    const address = offered && earlierAddress(version, offered);
    try {
      const served = address ? await servedPackage(address) : null;
      if (served) return { version, from: "repository", older: null, size: served.size };
      // As it is once the update has replaced this one, which is not kept.
      const older = previousPackage(version, KEPT_FOLDER, undefined, version);
      return { version, from: "nowhere", older: older?.version ?? null, size: 0 };
    } catch (error) {
      console.warn("[updates] whether Yore can be had again is not known:", String(error));
      return found?.wayBack?.version === version ? found.wayBack : null;
    }
  };

  const lookUp = async () => {
    mkdirSync(folder, { recursive: true });
    const local = join(folder, "local");
    if (!existsSync(local)) {
      rmSync(local, { force: true });
      symlinkSync(join(DATABASE, "local"), local);
    }
    const lock = join(folder, "db.lck");
    // Another program of the user's looks right now: what it finds is found.
    try {
      if (Date.now() - statSync(lock).mtimeMs < CHECK_MS) return;
      rmSync(lock, { force: true });
    } catch {
      // Nobody does.
    }
    const synced = await run("fakeroot", [
      "--",
      "pacman",
      "-Sy",
      "--disable-sandbox-filesystem",
      "--dbpath",
      folder,
      "--logfile",
      "/dev/null",
    ]);
    const error = synced.status === 0 ? "" : synced.err.trim().replaceAll("error: ", "");
    // With no answer from the servers, what was known before still waits.
    const waiting = synced.status === 0 ? await count() : (found?.waiting ?? []);
    keep({
      checked: Date.now(),
      error: synced.status === 0 ? "" : error || "pacman could not be run",
      waiting,
      wayBack: synced.status === 0 ? await wayBack(waiting) : (found?.wayBack ?? null),
    });
  };
  let looking: Promise<void> | null = null;
  const check = () =>
    (looking ??= (async () => {
      checking = true;
      changed();
      try {
        await lookUp();
      } catch (error) {
        keep({
          checked: Date.now(),
          error: error instanceof Error ? error.message : String(error),
          waiting: found?.waiting ?? [],
          wayBack: found?.wayBack ?? null,
        });
      } finally {
        looking = null;
        checking = false;
        readKept();
        changed();
        // What was installed meanwhile was not counted.
        settle();
      }
    })());

  /** Packages were installed or removed, by whomever. */
  // (Two that wait for a slow server would overtake each other without end.)
  const recount = oneAtATime(async () => {
    readKept();
    const known = found;
    if (known && !checking && existsSync(join(folder, "sync"))) {
      const waiting = await count();
      // The server may take its time over this.
      const next = counted(known, found, { ...known, waiting, wayBack: await wayBack(waiting) });
      if (next === "overtaken") settle();
      else if (next) keep(next);
    }
    await lookAtRestart();
  }, settle);
  let settling: ReturnType<typeof setTimeout> | undefined;
  function settle() {
    clearTimeout(settling);
    if (ended) return;
    settling = setTimeout(() => {
      // Half an update is no state to count in: that its lock goes comes here too.
      const done = existsSync(join(DATABASE, "db.lck")) ? lookAtRestart() : recount();
      done.catch((error: unknown) => {
        console.warn("[updates] what waits could not be counted:", String(error));
      });
    }, SETTLE_MS);
  }
  const follow = (path: string, then: (name: string | null) => void) => {
    try {
      watchers.push(
        watch(path, (_event, name) => {
          then(name);
        }),
      );
    } catch (error) {
      console.warn(`[updates] ${path} is not followed:`, String(error));
    }
  };

  let service: Promise<ReturnType<typeof openUpdatesService>> | null = null;
  const open = () =>
    (service ??= options.system().then((bus) =>
      openUpdatesService(bus, (now) => {
        const over = running?.outcome === null && now?.outcome !== null;
        running = now;
        if (now?.outcome) agreed = null;
        // The user has agreed to what they were shown. Anything else is asked.
        if (
          now?.question &&
          agreed &&
          PROCEED.test(now.question.text) &&
          wasShown(now.packages, agreed)
        ) {
          const { id } = now.question;
          agreed = null;
          running = { ...now, question: null };
          open()
            .then((made) => made.answer(id, "y"))
            .catch((error: unknown) => {
              console.warn("[updates] the update was not answered:", String(error));
            });
        }
        if (over) {
          readKept();
          // Nothing it brought waits any more. What still does is counted next.
          if (found && now?.kind === "update" && now.outcome === "done")
            found = { ...found, waiting: [], wayBack: null };
        }
        changed();
        if (over) settle();
      }),
    )).catch((error: unknown) => {
      // The next one who asks tries again.
      service = null;
      throw error;
    });
  /** Asks the service for something. */
  const ask = async <T>(work: (made: Awaited<ReturnType<typeof open>>) => Promise<T>) => {
    try {
      return await work(await open());
    } catch (error) {
      throw serviceError(error);
    }
  };

  mkdirSync(folder, { recursive: true });
  readKept();
  changed();
  follow(join(DATABASE, "local"), settle);
  follow(DATABASE, (name) => {
    if (name === "db.lck") settle();
  });
  follow(folder, (name) => {
    if (name !== "found.json") return;
    readKept();
    changed();
  });
  if (existsSync(KEPT_FOLDER)) follow(KEPT_FOLDER, settle);
  open().catch((error: unknown) => {
    console.warn("[updates] no update service:", String(error));
  });
  settle();
  const due = () => {
    // A release that is just being uploaded looks like a wrong signature, too.
    const wait = signatureRefused(found?.error ?? "") ? HOUR_MS : DAY_MS;
    if (Date.now() - (found?.checked ?? 0) >= wait) void check();
  };
  // Not while the desktop starts, and by the clock, not by the timer: the
  // computer may have slept.
  const timers = options.daily ? [setTimeout(due, 2 * 60_000), setInterval(due, 30 * 60_000)] : [];

  return {
    read: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    check,
    async update() {
      agreed = state.waiting;
      try {
        await ask((made) => made.start("update"));
      } catch (error) {
        // Nor to what somebody else begins later.
        agreed = null;
        throw error;
      }
    },
    async goBack() {
      if (!previous) throw new Error("No earlier version of Yore is available.");
      await ask((made) => made.start("go-back"));
    },
    answer: (question, answer) => ask((made) => made.answer(question, answer)),
    cancel: () => ask((made) => made.cancel()),
    output: () => ask((made) => made.output()),
    async restartDesktop() {
      await askDesktop(await options.session(), "Restart");
    },
    dispose() {
      ended = true;
      clearTimeout(settling);
      for (const timer of timers) clearTimeout(timer);
      for (const each of watchers) each.close();
      listeners.clear();
      service?.then(
        (made) => {
          made.dispose();
        },
        () => {},
      );
    },
  };
}
