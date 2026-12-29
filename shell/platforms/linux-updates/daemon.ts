// `yore-updates`: the one part of Yore that runs as root. The system bus
// starts it for the user's desktop, and it does three things, once polkit says
// that the user may: bring the whole computer up to date (`pacman -Syu`), put
// the previous version of Yore back, and install software an app of Yore's
// stands on. A caller names no file and no option, and a package only of the
// list this process was built with (`OPTIONAL_PACKAGES`). It ends when it has
// nothing to do.
//
// The update replaces the files this process was started from. All of its code
// is read by then: nothing is imported, and no file of Yore's opened, after it
// has begun to answer.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readlinkSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  connectDBus,
  DBusError,
  systemBusAddress,
  type DBusConnection,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { list, number } from "../../../sdk/platform/native/linux/dbus/objects.ts";
import { Variant } from "../../../sdk/platform/native/linux/dbus/wire.ts";
import {
  dropPackage,
  earlierAddress,
  hasSigned,
  installedVersion,
  KEPT_FOLDER,
  keepAfterUpdate,
  keepOnly,
  keepPackage,
  newerVersion,
  OFFER_FORMAT,
  offeredPackage,
  passedOver,
  previousPackage,
  setPassedOver,
  setReplaced,
  YORE_PACKAGE,
} from "../../../sdk/platform/native/linux/kept-packages.ts";
import {
  cannotResume,
  hasOutdated,
  PACMAN_ENVIRONMENT,
  PROCEED,
  type PacmanReport,
} from "../../../sdk/platform/native/linux/pacman.ts";
import {
  serveUpdates,
  UPDATE_ACTIONS,
  UPDATES_ERROR,
} from "../../../sdk/platform/native/linux/updates-bus.ts";
import { isOptionalPackage } from "../../../sdk/platform/optional-packages.ts";
import type { UpdateRun } from "../../../sdk/platform/system-updates.ts";
import { startTransaction, type Stopped, type Transaction } from "./transaction.ts";

/** How long it stays with nothing to do. A desktop that was started again
 *  meanwhile still learns how an update ended. */
const IDLE_MS = 2 * 60_000;
/** How long a question waits. pacman lets nothing else be installed while it
 *  does, and whoever could answer may be gone. */
const ANSWER_MS = 30 * 60_000;

const refused = (message: string) => new DBusError(`${UPDATES_ERROR}AccessDenied`, message);
const failed = (message: string) => new DBusError(`${UPDATES_ERROR}Failed`, message);

/** What pacman is set up with (`pacman-conf`). */
function pacmanSetting(name: string): string[] {
  const { stdout } = spawnSync("pacman-conf", [name], {
    env: { ...PACMAN_ENVIRONMENT },
    encoding: "utf8",
  });
  return stdout.split("\n").filter(Boolean);
}

/** Why nothing can be installed now, by pacman's lock in `database`; null when
 *  there is none. One that is left over is never taken away here: it says that
 *  an installation broke off, and may be somebody's on purpose. */
export function lockedBy(database: string, processes = "/proc"): string | null {
  const lock = join(database, "db.lck");
  try {
    if (!readdirSync(database).includes("db.lck")) return null;
  } catch {
    return null;
  }
  for (const pid of readdirSync(processes)) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      for (const fd of readdirSync(join(processes, pid, "fd")))
        if (readlinkSync(join(processes, pid, "fd", fd)) === lock)
          return "Another program is installing packages. Try again when it is done.";
    } catch {
      // It just ended.
    }
  }
  return `An earlier update was interrupted. To unlock updates, run this in Terminal: sudo rm ${lock}`;
}

/** Whether `sender` may do `action`, asking the user for a password if polkit
 *  wants one. */
async function permitted(bus: DBusConnection, sender: string, action: string): Promise<boolean> {
  const [answer] = await bus.call({
    destination: "org.freedesktop.PolicyKit1",
    path: "/org/freedesktop/PolicyKit1/Authority",
    interface: "org.freedesktop.PolicyKit1.Authority",
    member: "CheckAuthorization",
    signature: "(sa{sv})sa{ss}us",
    body: [
      ["system-bus-name", new Map([["name", new Variant("s", sender)]])],
      action,
      new Map(),
      // The user may be asked.
      1,
      "",
    ],
    timeout: 0,
  });
  return list(answer)[0] === true;
}

async function userOf(bus: DBusConnection, sender: string): Promise<number> {
  const [uid] = await bus.call({
    destination: "org.freedesktop.DBus",
    path: "/org/freedesktop/DBus",
    interface: "org.freedesktop.DBus",
    member: "GetConnectionUnixUser",
    signature: "s",
    body: [sender],
  });
  return number(uid);
}

/** Keeps the computer from sleeping and being switched off while process `pid`
 *  runs, whatever becomes of this one. (logind's lock is an open file, which
 *  its own tool holds.) */
function stayOn(why: string, pid: number): void {
  const inhibit = ["--what=shutdown:sleep", "--mode=block", "--who=Yore", `--why=${why}`];
  const child = spawn(
    "systemd-inhibit",
    [...inhibit, "tail", `--pid=${String(pid)}`, "-f", "/dev/null"],
    { stdio: "ignore", detached: true, env: { ...PACMAN_ENVIRONMENT } },
  );
  child.on("error", () => {});
  child.unref();
}

/** How a run ended, from how its pacman did. `stopped` is how somebody stopped
 *  it, `declined` whether its last question was answered with no. */
export function endingOf(
  {
    status,
    nothingToDo,
    errors,
    changed,
    packages,
  }: Pick<PacmanReport, "nothingToDo" | "errors" | "changed" | "packages"> & {
    readonly status: number | null;
  },
  stopped: Stopped | null,
  declined: boolean,
): Pick<UpdateRun, "outcome" | "error"> {
  if (status === 0) {
    // One that is interrupted between two packages ends as if all was well.
    if (stopped !== "interrupted" || changed >= packages.length)
      return { outcome: nothingToDo ? "nothing" : "done", error: "" };
    if (!changed) return { outcome: "cancelled", error: "" };
    return { outcome: "failed", error: "The update didn't finish. Update again." };
  }
  const ended =
    // What Ctrl+C has ended leaves 130.
    (stopped === "interrupted" && status === 130) ||
    stopped === "refused" ||
    (declined && !errors.length);
  if (ended && !changed) return { outcome: "cancelled", error: "" };
  return {
    outcome: "failed",
    error:
      errors.join("\n") ||
      `${changed ? "The update didn't finish. Update again." : "The update failed. Try again."} (pacman: ${status === null ? "ended early" : String(status)})`,
  };
}

export async function runUpdatesDaemon(options: {
  /** The folder of what pacman says (`$RUNTIME_DIRECTORY`). */
  readonly runtime: string;
  readonly kept?: string;
  readonly idleMs?: number;
}): Promise<void> {
  const { runtime, kept = KEPT_FOLDER, idleMs = IDLE_MS } = options;
  mkdirSync(runtime, { recursive: true, mode: 0o700 });
  const database = pacmanSetting("DBPath")[0] ?? "/var/lib/pacman/";
  const caches = pacmanSetting("CacheDir");
  const bus = await connectDBus(systemBusAddress());

  let run: UpdateRun | null = null;
  let transaction: Transaction | null = null;
  /** What an earlier part of the same run said. */
  let said = "";
  /** Whose run it is: the connection to the bus that began it, or was allowed
   *  to take it over, and its user. Only that one answers. */
  let owner = "";
  let ownerUser = -1;
  /** From when a run is allowed until it has ended. */
  let running = false;
  /** Callers whose user is being asked for a password. */
  let asking = 0;
  let stopped: Stopped | null = null;
  /** Asked again after each wait: it can change meanwhile. */
  const isStopped = () => stopped !== null;
  /** A question was answered with no: pacman ends without another word. */
  let declined = false;
  let done = () => {};
  const over = new Promise<void>((resolve) => {
    done = resolve;
  });
  let idle: ReturnType<typeof setTimeout> | undefined;
  const rest = () => {
    clearTimeout(idle);
    if (!running && !asking) idle = setTimeout(done, idleMs);
  };
  let unanswered: ReturnType<typeof setTimeout> | undefined;
  let waitingFor = 0;
  let asked = 0;

  /** Stops the run; false when it is too late. */
  const stop = () => {
    // Between two pacmans there is none to interrupt: the next does not begin.
    const how = transaction ? transaction.cancel() : "interrupted";
    if (how) stopped = how;
    return how !== null;
  };
  /** Where an earlier Yore is downloaded to once more, which was agreed to with
   *  the update and asks nothing; "" for none. */
  let again = "";
  /** All that a way back changes: who asked for it has said yes to that. */
  let wayBack = "";

  const look = () => {
    if (!transaction || !run) return;
    let now = transaction.read();
    if (
      wayBack &&
      now.question &&
      PROCEED.test(now.question.text) &&
      now.packages.join() === wayBack &&
      transaction.answer(now.question.id, "y")
    )
      now = transaction.read();
    const { phase, step } = now;
    const { packages, question } = again ? { packages: [], question: null } : now;
    asked = now.question?.id ?? asked;
    const [ready, total] =
      phase === "downloading"
        ? [transaction.downloaded(), now.downloadBytes]
        : [now.changed, packages.length];
    // (Of a package from an address pacman does not say how large it is.)
    const done = phase === "downloading" && !total ? ready : Math.min(ready, total);
    run = { ...run, phase, step, packages, question, done, total };
    if ((question?.id ?? 0) !== waitingFor) {
      waitingFor = question?.id ?? 0;
      clearTimeout(unanswered);
      if (waitingFor) unanswered = setTimeout(stop, ANSWER_MS);
    }
    served?.changed();
  };
  /** Runs pacman to its end; its status and what it reported. */
  const pacman = async (...args: string[]) => {
    const made = startTransaction({
      // pacman asks on stderr, at once, and writes what there is to choose from
      // on stdout, which into a file would come when it has been answered.
      command: ["stdbuf", "-oL", "pacman", ...args, "--color", "never"],
      output: join(runtime, "output"),
      caches: again ? [again] : caches,
      asked,
      changed: look,
    });
    transaction = made;
    if (made.pid) stayOn("Installing software", made.pid);
    const status = await made.ended;
    look();
    clearTimeout(unanswered);
    waitingFor = 0;
    said += made.text();
    // The next one begins with those from the start.
    for (const name of cannotResume(made.text()))
      for (const cache of caches)
        try {
          rmSync(join(cache, `${name}.part`), { force: true });
        } catch (error) {
          // A cache that is only read. How pacman ended still counts.
          console.warn("[yore-updates] a broken download stays:", String(error));
        }
    transaction = null;
    return { ...made.read(), status };
  };
  type Ended = Awaited<ReturnType<typeof pacman>>;

  /** Has pacman download the package of Yore `version` from `address`, to keep it:
   *  whether that is done. */
  const keepAgain = async (version: string, address: string): Promise<boolean> => {
    // pacman leaves there what it has refused, too: none of that may come into
    // its cache, or to the packages that are kept.
    const folder = join(kept, ".again");
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true, mode: 0o755 });
    again = folder;
    try {
      // (It ends well only if it takes the signature, where it asks for one.)
      const { status } = await pacman("-Uw", "--noconfirm", "--cachedir", folder, address);
      return status === 0 && hasSigned(version, folder) && keepPackage(version, [folder], kept);
    } finally {
      again = "";
      rmSync(folder, { recursive: true, force: true });
    }
  };

  /** Updates everything, and installs `names` with it. */
  const update = async (names: readonly string[] = []): Promise<Ended> => {
    // What is here already is not installed again.
    const wanted = names.length ? ["--needed", ...names] : [];
    const before = installedVersion(database);
    // One that was installed from a file of the user's is not in pacman's cache.
    const missing = before !== null && !keepPackage(before, caches, kept) ? before : null;
    if (before) setReplaced(before, kept);
    let ended: Ended;
    const past = passedOver(before, kept);
    if (past || missing) {
      ended = await pacman("-Sy");
      if (ended.status === 0) {
        if (isStopped()) return { ...ended, status: 130 };
        // (Of a package in its cache pacman would name that file.)
        const own = ["--print-format", OFFER_FORMAT, "--cachedir", runtime];
        const offered = offeredPackage(
          spawnSync("pacman", ["-Sdd", "--print", ...own, YORE_PACKAGE], {
            env: { ...PACMAN_ENVIRONMENT },
            encoding: "utf8",
          }).stdout,
        );
        const comes = offered !== null && offered.version !== past;
        if (missing && comes && newerVersion(offered.version, missing)) {
          const address = earlierAddress(missing, offered);
          const has = address !== null && (await keepAgain(missing, address));
          if (isStopped()) return { ...ended, status: 130 };
          // The update may be one that matters: it goes on without.
          const older = previousPackage(missing, kept);
          if (!has)
            said += `After this update you can${older ? ` only go back to Yore ${older.version}, not ${missing}` : `'t go back to Yore ${missing}`}.\n\n`;
        }
        // The version the user went back from does not come again: a newer one does.
        ended = await pacman(
          "-Su",
          ...(past && offered?.version === past ? [`--ignore=${YORE_PACKAGE}`] : []),
          ...wanted,
        );
      }
    } else ended = await pacman("-Syu", ...wanted);
    const after = installedVersion(database);
    if (after && after !== before) {
      if (past) {
        setPassedOver(null, kept);
        dropPackage(past, kept);
      }
      // For the next time, before pacman's cache is emptied.
      keepPackage(after, caches, kept);
      keepAfterUpdate(before, after, kept);
    }
    return ended;
  };
  const install = (names: readonly string[], withUpdate: boolean): Promise<Ended> => {
    if (withUpdate) return update(names);
    // Its databases are ahead of what is installed: what came from them now
    // may need newer libraries than there are.
    const { stdout } = spawnSync("pacman", ["-Qu"], {
      env: { ...PACMAN_ENVIRONMENT },
      encoding: "utf8",
    });
    if (hasOutdated(stdout)) throw failed("This computer has to be brought up to date first.");
    return pacman("-S", "--needed", ...names);
  };
  const goBack = async (): Promise<Ended> => {
    const from = installedVersion(database);
    const previous = previousPackage(from, kept);
    if (!previous) throw failed("No earlier version of Yore is available.");
    wayBack = `${YORE_PACKAGE}-${previous.version}`;
    const ended = await pacman("-U", previous.file);
    if (from && installedVersion(database) === previous.version) {
      setPassedOver(from, kept);
      keepOnly([previous.version], kept);
    }
    return ended;
  };

  const going = () => running;
  /** Refuses `sender` a say in this run, unless it is theirs or polkit gives it
   *  to them: a window that was closed is followed by another. */
  const admit = async (sender: string) => {
    const none = () => failed("Nothing is being installed now.");
    if (!running || !run) throw none();
    if (sender === owner) return;
    const user = await userOf(bus, sender);
    if (user !== ownerUser && user !== 0) throw refused("Another user began this.");
    const { kind } = run;
    if (!(await permitted(bus, sender, UPDATE_ACTIONS[kind]))) throw refused("It was not allowed.");
    // It may have ended while the password was typed.
    if (!going() || run.kind !== kind) throw none();
    owner = sender;
  };

  /** Begins `work` for `sender`, once polkit says that they may. */
  const begin = async (
    kind: UpdateRun["kind"],
    sender: string,
    work: () => Promise<Ended>,
    ready = () => {},
  ) => {
    const busy = () => {
      if (running) throw failed("Software is already being installed.");
    };
    busy();
    asking++;
    clearTimeout(idle);
    let user: number;
    try {
      user = await userOf(bus, sender);
      if (!(await permitted(bus, sender, UPDATE_ACTIONS[kind])))
        throw refused("It was not allowed. Nothing was changed.");
    } finally {
      asking--;
      rest();
    }
    // Another may have begun while the password was typed. From here on nobody
    // comes between.
    busy();
    const locked = lockedBy(database.replace(/\/+$/, ""));
    if (locked) throw failed(locked);
    ready();
    running = true;
    clearTimeout(idle);
    owner = sender;
    ownerUser = user;
    said = "";
    stopped = null;
    declined = false;
    wayBack = "";
    run = {
      kind,
      phase: "preparing",
      step: "",
      done: 0,
      total: 0,
      packages: [],
      question: null,
      outcome: null,
      error: "",
    };
    Promise.resolve()
      .then(work)
      .then(
        (ended) => endingOf(ended, stopped, declined),
        (error: unknown): Pick<UpdateRun, "outcome" | "error"> => ({
          outcome: "failed",
          error: error instanceof Error ? error.message : String(error),
        }),
      )
      .then((ending) => {
        running = false;
        transaction = null;
        if (run) run = { ...run, question: null, ...ending };
        served?.changed();
        console.log(`[yore-updates] ${kind}: ${String(ending.outcome)} ${ending.error}`);
        rest();
      })
      .catch((error: unknown) => {
        console.error("[yore-updates]", error);
        done();
      });
    served?.changed();
  };

  const served = await serveUpdates(bus, {
    read: () => run,
    start: (kind, sender) =>
      kind === "update"
        ? begin(kind, sender, () => update())
        : begin(kind, sender, goBack, () => {
            if (!previousPackage(installedVersion(database), kept))
              throw failed("No earlier version of Yore is available.");
          }),
    async install(names, withUpdate, sender) {
      const strange = names.find((name) => !isOptionalPackage(name));
      if (strange !== undefined || !names.length)
        throw refused(`Yore does not install ${strange ?? "nothing"}.`);
      await begin("install", sender, () => install([...new Set(names)], withUpdate));
    },
    async answer(question, answer, sender) {
      await admit(sender);
      if (!transaction?.answer(question, answer)) throw failed("That is not being asked.");
      declined = answer === "n";
    },
    async cancel(sender) {
      await admit(sender);
      if (!stop()) throw failed("It is too late to stop: the packages are being changed.");
    },
    output: () => said + (transaction?.text() ?? ""),
  });
  if (!served) throw new Error("Another yore-updates runs already");
  bus.onLost(() => {
    // Nobody can answer any more, and what has begun must still end.
    if (running) stop();
    if (!transaction) done();
    else void transaction.ended.then(done, done);
  });
  rest();
  await over;
  served.stop();
  bus.close();
}

/** `yore-updates`, run by the shared Bun. */
export async function main(environment: Readonly<Record<string, string | undefined>>) {
  let status = 0;
  try {
    if (process.getuid?.() !== 0) throw new Error("The system starts it, as root");
    process.umask(0o022);
    await runUpdatesDaemon({ runtime: environment["RUNTIME_DIRECTORY"] ?? "/run/yore-updates" });
  } catch (error) {
    console.error("[yore-updates]", error instanceof Error ? error.message : error);
    status = 1;
  }
  process.exit(status);
}
