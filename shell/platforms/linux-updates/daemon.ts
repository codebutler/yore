// `yore-updates`: the one part of Yore that runs as root. The system bus
// starts it for the user's desktop, and it does two things, once polkit says
// that the user may: bring the whole computer up to date (`pacman -Syu`), and
// put the previous version of Yore back. A caller names no package, no file
// and no option. It ends when it has nothing to do.
//
// The update replaces the files this process was started from. All of its code
// is read by then: nothing is imported, and no file of Yore's opened, after it
// has begun to answer.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readlinkSync } from "node:fs";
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
  installedVersion,
  KEPT_FOLDER,
  keepOnly,
  keepPackage,
  passedOver,
  previousPackage,
  setPassedOver,
  setReplaced,
  YORE_PACKAGE,
} from "../../../sdk/platform/native/linux/kept-packages.ts";
import { PACMAN_ENVIRONMENT } from "../../../sdk/platform/native/linux/pacman.ts";
import {
  serveUpdates,
  UPDATE_ACTIONS,
  UPDATES_ERROR,
} from "../../../sdk/platform/native/linux/updates-bus.ts";
import type { UpdateRun } from "../../../sdk/platform/system-updates.ts";
import { startTransaction, type Transaction } from "./transaction.ts";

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
  return `An installation broke off earlier and left pacman locked, though nothing is installing now. Look at the end of /var/log/pacman.log, then take the lock away in a terminal: sudo rm ${lock}`;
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

/** Keeps the computer from sleeping and being switched off; the function it
 *  gives lets go. (logind's lock is an open file, which its own tool holds.) */
function stayOn(why: string): () => void {
  const child = spawn(
    "systemd-inhibit",
    ["--what=shutdown:sleep", "--mode=block", "--who=Yore", `--why=${why}`, "cat"],
    { stdio: ["pipe", "ignore", "ignore"], env: { ...PACMAN_ENVIRONMENT } },
  );
  child.on("error", () => {});
  child.stdin.on("error", () => {});
  return () => {
    child.stdin.end();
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
  /** Whose run it is: only they answer. */
  let owner = -1;
  let starting = false;
  let cancelled = false;
  /** A question was answered with no: pacman ends without another word. */
  let declined = false;
  let done = () => {};
  const over = new Promise<void>((resolve) => {
    done = resolve;
  });
  let idle: ReturnType<typeof setTimeout> | undefined;
  const rest = () => {
    clearTimeout(idle);
    if (!transaction && !starting) idle = setTimeout(done, idleMs);
  };
  let unanswered: ReturnType<typeof setTimeout> | undefined;
  let waitingFor = 0;

  const look = () => {
    if (!transaction || !run) return;
    const now = transaction.read();
    const { phase, step, packages, question } = now;
    const [ready, total] =
      phase === "downloading"
        ? [transaction.downloaded(), now.downloadBytes]
        : [now.changed, packages.length];
    run = { ...run, phase, step, packages, question, done: Math.min(ready, total), total };
    if ((question?.id ?? 0) !== waitingFor) {
      waitingFor = question?.id ?? 0;
      clearTimeout(unanswered);
      if (waitingFor)
        unanswered = setTimeout(() => {
          transaction?.cancel();
        }, ANSWER_MS);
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
      caches,
      changed: look,
    });
    transaction = made;
    const status = await made.ended;
    look();
    clearTimeout(unanswered);
    waitingFor = 0;
    said += made.text();
    transaction = null;
    return { ...made.read(), status };
  };
  type Ended = Awaited<ReturnType<typeof pacman>>;

  const update = async (): Promise<Ended> => {
    const before = installedVersion(database);
    if (before && !keepPackage(before, caches, kept))
      said += `There is no package of Yore ${before} to go back to: pacman has none in its cache.\n\n`;
    if (before) setReplaced(before, kept);
    let ended: Ended;
    const past = passedOver(kept);
    if (past) {
      // The version the user went back from does not come again: a newer one does.
      ended = await pacman("-Sy");
      if (ended.status === 0) {
        const offered = spawnSync(
          "pacman",
          ["-S", "--print", "--print-format", "%v", YORE_PACKAGE],
          { env: { ...PACMAN_ENVIRONMENT }, encoding: "utf8" },
        ).stdout.trim();
        ended = await pacman("-Su", ...(offered === past ? [`--ignore=${YORE_PACKAGE}`] : []));
      }
    } else ended = await pacman("-Syu");
    const after = installedVersion(database);
    if (after && after !== before) {
      if (past) setPassedOver(null, kept);
      // For the next time, before pacman's cache is emptied.
      keepPackage(after, caches, kept);
      const previous = before && previousPackage(after, kept) ? before : null;
      if (previous) keepOnly([previous, after], kept);
    }
    return ended;
  };
  const goBack = async (): Promise<Ended> => {
    const from = installedVersion(database);
    const previous = previousPackage(from, kept);
    if (!previous) throw failed("No earlier version of Yore is kept on this computer.");
    const ended = await pacman("-U", previous.file);
    if (from && installedVersion(database) === previous.version) {
      setPassedOver(from, kept);
      keepOnly([previous.version], kept);
    }
    return ended;
  };

  const served = await serveUpdates(bus, {
    read: () => run,
    async start(kind, sender) {
      const busy = () => {
        if (transaction || starting) throw failed("An update is already going on.");
      };
      busy();
      starting = true;
      clearTimeout(idle);
      try {
        const uid = await userOf(bus, sender);
        if (!(await permitted(bus, sender, UPDATE_ACTIONS[kind])))
          throw refused("It was not allowed. Nothing was changed.");
        const locked = lockedBy(database.replace(/\/+$/, ""));
        if (locked) throw failed(locked);
        if (kind === "go-back" && !previousPackage(installedVersion(database), kept))
          throw failed("No earlier version of Yore is kept on this computer.");
        owner = uid;
      } catch (error) {
        starting = false;
        rest();
        throw error;
      }
      said = "";
      cancelled = false;
      declined = false;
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
      const release = stayOn(kind === "update" ? "Installing updates" : "Putting Yore back");
      (kind === "update" ? update() : goBack())
        .then(
          ({ status, nothingToDo, errors, changed }): Pick<UpdateRun, "outcome" | "error"> =>
            status === 0
              ? { outcome: nothingToDo ? "nothing" : "done", error: "" }
              : cancelled || (declined && !errors.length)
                ? { outcome: "cancelled", error: "" }
                : {
                    outcome: "failed",
                    error:
                      errors.join("\n") ||
                      `pacman ended ${status === null ? "before it was done" : `with status ${String(status)}`}.${changed ? " What it had begun may be half installed: update again." : ""}`,
                  },
          (error: unknown): Pick<UpdateRun, "outcome" | "error"> => ({
            outcome: "failed",
            error: error instanceof Error ? error.message : String(error),
          }),
        )
        .then((ending) => {
          release();
          starting = false;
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
    },
    async answer(question, answer, sender) {
      const uid = await userOf(bus, sender);
      if (uid !== owner && uid !== 0) throw refused("Another user began this update.");
      if (!transaction?.answer(question, answer)) throw failed("That is not being asked.");
      declined = answer === "n";
    },
    async cancel(sender) {
      const uid = await userOf(bus, sender);
      if (uid !== owner && uid !== 0) throw refused("Another user began this update.");
      if (!transaction?.cancel())
        throw failed("It is too late to stop: the packages are being changed.");
      cancelled = true;
    },
    output: () => said + (transaction?.text() ?? ""),
  });
  if (!served) throw new Error("Another yore-updates runs already");
  bus.onLost(() => {
    // Nobody can answer any more, and what has begun must still end.
    transaction?.cancel();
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
