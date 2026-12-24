// The computer's people for the Users panel. Anybody may read who there is; what
// changes them is `yore-users` (scripts/native/linux/session/), which pkexec
// starts as root once an administrator's password was given. Somebody's own
// password is changed by `passwd`, as in a terminal.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, watch } from "node:fs";
import { readFile } from "node:fs/promises";
import type { ComputerUser, ComputerUsersHost } from "../../computer-users.ts";
import type { DBusConnection } from "./dbus/connection.ts";
import { list, number } from "./dbus/objects.ts";
import { checkPassword, isOneLine, uncounted, withLines } from "./pam.ts";
import { listUsers, type LoginUser } from "./passwd.ts";

const LOGIN = "org.freedesktop.login1";
const MANAGER = {
  destination: LOGIN,
  path: "/org/freedesktop/login1",
  interface: `${LOGIN}.Manager`,
} as const;
/** Where AccountsService keeps pictures, whether it is there or not. */
const PICTURES = "/var/lib/AccountsService/icons";

/** The members of the group whose users polkit takes for administrators:
 *  Debian's `sudo`, everybody else's `wheel`. */
export function administratorsIn(group: string, isDebian: boolean): readonly string[] {
  const name = isDebian ? "sudo" : "wheel";
  const line = group.split("\n").find((each) => each.startsWith(`${name}:`));
  return line?.split(":")[3]?.split(",").filter(Boolean) ?? [];
}

export function usersOf(
  people: readonly LoginUser[],
  about: {
    readonly you: number;
    readonly loggedIn: ReadonlySet<number>;
    readonly administrators: readonly string[];
    readonly pictureOf: (name: string) => string | null;
  },
): readonly ComputerUser[] {
  return people.map(({ name, label, uid }) => ({
    name,
    label,
    isYou: uid === about.you,
    isLoggedIn: uid === about.you || about.loggedIn.has(uid),
    isAdministrator: about.administrators.includes(name),
    picture: about.pictureOf(name),
  }));
}

/** What `passwd` says went wrong, as a sentence of its own. */
export function passwordProblem(said: string): string {
  const bad = /BAD PASSWORD: *(.+)/.exec(said)?.[1]?.trim();
  if (bad) return `Choose a different password: ${bad.replace(/\.$/, "")}.`;
  if (/longer password/i.test(said)) return "Choose a longer password.";
  if (/unchanged/i.test(said)) return "This is already your password.";
  return "The password wasn’t changed. Try again.";
}

interface Ended {
  readonly status: number | null;
  readonly out: string;
  readonly errors: string;
}

function run(
  command: string,
  args: readonly string[],
  input: string | Uint8Array = "",
): Promise<Ended> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, LC_ALL: "C" },
    });
    let out = "";
    let errors = "";
    child.stdout.setEncoding("utf8").on("data", (data: string) => (out += data));
    child.stderr.setEncoding("utf8").on("data", (data: string) => (errors += data));
    child.on("error", reject);
    child.on("close", (status) => {
      resolve({ status, out, errors: errors.trim() });
    });
    // One that ended before it read this says why itself.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

export function computerUsers(options: {
  readonly open: () => Promise<DBusConnection>;
  /** The folder of `yore-users`, and of `yore-pam-helper`. */
  readonly programs: string;
  readonly run?: typeof run;
}): ComputerUsersHost {
  const start = options.run ?? run;
  /** What the helper printed; null where nobody allowed it. */
  const ask = async (
    program: "yore-users" | "yore-own-picture",
    args: readonly string[],
    input?: string | Uint8Array,
  ): Promise<string | null> => {
    const { status, out, errors } = await start(
      "pkexec",
      ["--disable-internal-agent", `${options.programs}/${program}`, ...args],
      input,
    );
    if (status === 0) return out;
    // 126: the question was closed. 127 is also a question that nobody asked.
    if (status === 126 || (status === 127 && /not authorized/i.test(errors))) return null;
    throw new Error(errors || "Couldn’t make this change. Try again.");
  };
  const done = (answer: string | null) => answer !== null;

  const loggedIn = async (): Promise<ReadonlySet<number>> => {
    const [sessions] = await (await options.open()).call({ ...MANAGER, member: "ListSessions" });
    // Each is its id, whose it is by number, by name, the seat, its object.
    return new Set(list(sessions).map((each) => number(list(each)[1])));
  };
  const read = async (): Promise<readonly ComputerUser[]> => {
    const [people, group, here] = await Promise.all([
      listUsers(),
      readFile("/etc/group", "utf8").catch(() => ""),
      loggedIn(),
    ]);
    return usersOf(people, {
      you: process.getuid?.() ?? -1,
      loggedIn: here,
      administrators: administratorsIn(group, existsSync("/etc/debian_version")),
      pictureOf(name) {
        try {
          const png = readFileSync(`${PICTURES}/${name}`);
          return `data:image/png;base64,${png.toString("base64")}`;
        } catch {
          return null;
        }
      },
    });
  };

  return {
    follow(changed) {
      let stopped = false;
      let last = "";
      let looks = 0;
      const stops: (() => void)[] = [];
      let soon: ReturnType<typeof setTimeout> | null = null;
      const look = () => {
        soon = null;
        const nth = ++looks;
        read()
          .catch((error: unknown) => {
            console.warn("[users]", String(error));
            return null;
          })
          .then((users) => {
            const said = JSON.stringify(users);
            // A slow look does not put back what a later one has seen.
            if (stopped || nth !== looks || said === last) return;
            last = said;
            changed(users);
          })
          .catch((error: unknown) => {
            console.warn("[users]", String(error));
          });
      };
      const later = () => {
        soon ??= setTimeout(look, 200);
      };
      for (const folder of ["/etc", PICTURES]) {
        try {
          const watcher = watch(folder, (_event, file) => {
            // /etc's are replaced by files of another name.
            if (folder !== "/etc" || !file || /^(?:passwd|group)/.test(file)) later();
          });
          watcher.on("error", () => {
            watcher.close();
          });
          stops.push(() => {
            watcher.close();
          });
        } catch {
          // Nobody has a picture yet.
        }
      }
      options.open().then(
        (bus) => {
          if (stopped) return;
          for (const member of ["SessionNew", "SessionRemoved"])
            stops.push(
              bus.subscribe(
                { sender: LOGIN, path: MANAGER.path, interface: MANAGER.interface, member },
                later,
              ),
            );
        },
        () => {},
      );
      look();
      return () => {
        stopped = true;
        if (soon) clearTimeout(soon);
        for (const stop of stops) stop();
      };
    },
    async add({ name, label, password, isAdministrator }) {
      return done(
        await withLines([password], (typed) =>
          ask("yore-users", ["add", name, isAdministrator ? "yes" : "no", label], typed),
        ),
      );
    },
    async setAdministrator(name, on) {
      return done(await ask("yore-users", ["administrator", name, on ? "yes" : "no"]));
    },
    async setPassword(name, password) {
      return done(
        await withLines([password], (typed) => ask("yore-users", ["password", name], typed)),
      );
    },
    async setOwnPassword(from, to) {
      // `passwd` says the same of a wrong password and of one it will not take.
      const helper = `${options.programs}/yore-pam-helper`;
      const { right, message } = await checkPassword(uncounted(helper), from, {
        signal: AbortSignal.timeout(60_000),
      });
      if (!right) throw new Error(message ?? "Your current password is wrong. Try again.");
      if (!isOneLine(to)) throw new Error("A password can’t have line breaks.");
      const { status, errors } = await withLines([from, to, to], (typed) =>
        start("passwd", [], typed),
      );
      if (status !== 0) throw new Error(passwordProblem(errors));
    },
    async setPicture(user, png) {
      const picture = png ?? new Uint8Array();
      return done(
        user.isYou
          ? await ask("yore-own-picture", [], picture)
          : await ask("yore-users", ["picture", user.name], picture),
      );
    },
    async filesOf(name) {
      const said = await ask("yore-users", ["count", name]);
      if (said === null) return null;
      const [, files, bytes, folder = ""] = /^(\d+) (\d+) (.*)$/m.exec(said) ?? [];
      return { files: Number(files ?? 0), bytes: Number(bytes ?? 0), folder };
    },
    async remove(name, deleteFiles) {
      const said = await ask("yore-users", ["remove", name, deleteFiles ? "delete" : "keep"]);
      return said === null ? null : { keptIn: said.trim() || null };
    },
  };
}
