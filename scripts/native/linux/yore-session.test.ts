// The login session's script (session/yore-session), over a desktop that only
// ends as it is told to.
import { afterEach, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { END_STATUS } from "./ending.ts";

const made: string[] = [];
afterEach(() => {
  for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true });
});

/** Whether a program of this group lives. One that has ended counts for a signal
 *  until its parent asks for it, which in a container may be never. */
function livesInGroup(group: number): boolean {
  if (!existsSync("/proc/self/stat"))
    return spawnSync("pgrep", ["-g", String(group)]).stdout.length > 0;
  return readdirSync("/proc").some((pid) => {
    if (!/^\d+$/.test(pid)) return false;
    try {
      // After the name, which may have anything in it: state, parent, group.
      const [, rest = ""] = /^.*\) (.*)/s.exec(readFileSync(`/proc/${pid}/stat`, "utf8")) ?? [];
      const [state = "", , its] = rest.split(" ");
      return Number(its) === group && !"ZX".includes(state);
    } catch {
      return false; // it has gone meanwhile
    }
  });
}

/** Runs a login whose desktops end with `statuses`, the last one over again;
 *  how many there were, and the login's own status. */
function login(statuses: readonly number[], before = "") {
  const { desktops, status, stdout } = session(statuses, {}, before);
  return { desktops, status, stdout };
}

function session(
  statuses: readonly number[],
  own: Readonly<Record<string, string>> = {},
  before = "",
  beside = false,
) {
  const home = mkdtempSync(join(tmpdir(), "yore-login-"));
  made.push(home);
  const runs = join(home, "runs");
  writeFileSync(runs, "");
  const desktop = join(home, "yore-compositor");
  writeFileSync(
    desktop,
    `#!/bin/sh
echo >> "${runs}"
echo "$XKB_DEFAULT_LAYOUT/$XKB_DEFAULT_VARIANT" > "${home}/keyboard"
echo "$LANG/$LC_TIME/$LC_NUMERIC" > "${home}/language"
echo "$YORE_NET_TEST_RELAY" > "${home}/relay"
# With it, what outlives the login would count as one.
! (: >&9) 2>/dev/null || echo "The desktop has number 9" >> "${home}/systemd/asked"
set -- ${statuses.join(" ")}
n=$(($(wc -l < "${runs}")))
# One that is started without end is a failure of this test's.
[ "$n" -le 6 ] || exit 0
[ "$n" -le $# ] || n=$#
shift $((n - 1))
exit "$1"
`,
  );
  chmodSync(desktop, 0o755);
  // What the update before replaced, kept as the update service keeps it.
  const kept = join(home, "kept");
  mkdirSync(kept);
  const program = (name: string, script: string) => {
    writeFileSync(join(home, name), `#!/bin/sh\n${script}\n`);
    chmodSync(join(home, name), 0o755);
  };
  program("pacman", "echo yore-desktop 2-1");
  if (before) {
    writeFileSync(join(kept, "replaced"), `${before}\n`);
    writeFileSync(join(kept, `yore-desktop-${before}-any.pkg.tar.zst`), "");
    writeFileSync(join(kept, `yore-desktop-${before}-any.pkg.tar.zst.sig`), "");
  }
  // The user's systemd, which writes down what it is asked to do.
  mkdirSync(join(home, "systemd"));
  writeFileSync(join(home, "systemd/asked"), "");
  program(
    "systemctl",
    `[ "$2" != show-environment ] || { echo "$SERVICES_HAVE"; exit; }
echo "$*" >> "${home}/systemd/asked"`,
  );
  const manager = Bun.listen({
    unix: join(home, "systemd/private"),
    socket: { data() {} },
  });
  const script = join(import.meta.dir, "session/yore-session");
  const second = `held="$XDG_RUNTIME_DIR/yore/sessions"
mkdir -p "\${held%/*}"
flock -s -F "$held" sleep 60 &
while flock -n -x "$held" true; do sleep 0.1; done
sh "$1"
status=$?
kill $!
exit $status`;
  const { status, stdout } = spawnSync("sh", beside ? ["-c", second, "sh", script] : [script], {
    timeout: 20_000,
    env: {
      HOME: home,
      PATH: `${home}:/usr/bin:/bin`,
      XDG_RUNTIME_DIR: home,
      XDG_STATE_HOME: home,
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/nowhere",
      YORE_KEPT_PACKAGES: kept,
      ...own,
    },
    encoding: "utf8",
  });
  manager.stop(true);
  return {
    asked: readFileSync(join(home, "systemd/asked"), "utf8").split("\n").filter(Boolean),
    desktops: readFileSync(runs, "utf8").length,
    status,
    stdout,
    keyboard: readFileSync(join(home, "keyboard"), "utf8").trim(),
    language: readFileSync(join(home, "language"), "utf8").trim(),
    relay: readFileSync(join(home, "relay"), "utf8").trim(),
  };
}

test("it types as the computer does, and else as the text console", () => {
  const folder = mkdtempSync(join(tmpdir(), "yore-console-"));
  made.push(folder);
  const YORE_VCONSOLE = join(folder, "vconsole.conf");
  const YORE_KEYMAPS = join(folder, "map");
  const YORE_KEYBOARD = join(folder, "keyboard");
  const YORE_XKB_CONF = join(folder, "00-keyboard.conf");
  const files = {
    YORE_LOGIN_KEYBOARD: join(import.meta.dir, "session/login-keyboard"),
    YORE_VCONSOLE,
    YORE_KEYMAPS,
    YORE_KEYBOARD,
    YORE_XKB_CONF,
  };
  writeFileSync(
    YORE_KEYMAPS,
    "# a table\nsg\t\tch\tpc105\tde_nodeadkeys\tterminate:x\tde-CH\nde-latin1\tde\tpc105\t-\tterminate:x\t-\n",
  );
  const typed = (says: string, own: Readonly<Record<string, string>> = {}) => {
    writeFileSync(YORE_VCONSOLE, says);
    const { keyboard } = session([END_STATUS.logoff], { ...files, ...own });
    return keyboard;
  };
  expect(typed("KEYMAP=de-latin1\nFONT=x\n")).toBe("de/");
  expect(typed('KEYMAP="sg"\n')).toBe("ch/de_nodeadkeys");
  expect(typed("KEYMAP=us\nXKBLAYOUT=fr\nXKBVARIANT=oss\n")).toBe("fr/oss");
  expect(typed("KEYMAP=nobody-knows\n")).toBe("/");
  expect(typed("KEYMAP=sg\n", { XKB_DEFAULT_LAYOUT: "de" })).toBe("de/");
  // Debian has it in a file of its own.
  writeFileSync(YORE_KEYBOARD, 'XKBMODEL="pc105"\nXKBLAYOUT="us,ru"\nXKBVARIANT=",phonetic"\n');
  expect(typed("KEYMAP=sg\n")).toBe("us,ru/,phonetic");
  writeFileSync(YORE_KEYBOARD, "# nothing\n");
  expect(typed("KEYMAP=sg\n")).toBe("ch/de_nodeadkeys");
  writeFileSync(YORE_XKB_CONF, '  Option "XkbLayout" "cz"\n  Option "XkbVariant" "qwerty"\n');
  expect(typed("KEYMAP=sg\n")).toBe("cz/qwerty");
  // A computer without that part types by its own default.
  expect(typed("KEYMAP=sg\n", { YORE_LOGIN_KEYBOARD: "/nowhere" })).toBe("/");
});

test("it speaks the language of the computer now, not of when the login screen started", () => {
  const folder = mkdtempSync(join(tmpdir(), "yore-locale-"));
  made.push(folder);
  const YORE_LOCALE = join(folder, "locale.conf");
  const spoken = (says: string, own: Readonly<Record<string, string>> = {}) => {
    writeFileSync(YORE_LOCALE, says);
    const before = { LANG: "en_US.UTF-8", LC_NUMERIC: "en_US.UTF-8" };
    return session([END_STATUS.logoff], { ...before, YORE_LOCALE, ...own }).language;
  };
  expect(spoken('LANG=de_DE.UTF-8\nLC_TIME="ca_ES.UTF-8@valencia"\n')).toBe(
    "de_DE.UTF-8/ca_ES.UTF-8@valencia/",
  );
  expect(spoken("LANG=de_DE.UTF-8; reboot\n")).toBe("en_US.UTF-8//en_US.UTF-8");
  expect(spoken("LANG=de_DE.UTF-8\n", { GDM_LANG: "x" })).toBe("en_US.UTF-8//en_US.UTF-8");
});

test("a computer under test has its programs keep to its relay, as the user's services do", () => {
  const relay = (own: Readonly<Record<string, string>>) => session([END_STATUS.logoff], own).relay;
  const SERVICES_HAVE = "LANG=C\nYORE_NET_TEST_RELAY=ws://127.0.0.1:8765/\nPATH=/bin";
  expect(relay({ SERVICES_HAVE })).toBe("ws://127.0.0.1:8765/");
  expect(relay({ SERVICES_HAVE, YORE_NET_TEST_RELAY: "ws://127.0.0.1:1/" })).toBe(
    "ws://127.0.0.1:1/",
  );
  expect(relay({ SERVICES_HAVE: "LANG=C" })).toBe("");
});

test("a desktop that keeps failing gives the login back, whoever restarts it", () => {
  expect(login([END_STATUS.fault])).toEqual({ desktops: 3, status: 1, stdout: "" });
}, 90_000);

test("one the user restarts is started again as often as they like", () => {
  const { restart, logoff } = END_STATUS;
  expect(login([restart, restart, restart, restart, logoff])).toEqual({
    desktops: 5,
    status: 0,
    stdout: "",
  });
}, 90_000);

test("one that does not start says how to go back, and waits for nobody it cannot ask", () => {
  const { status, stdout } = login([END_STATUS.fault], "1-1");
  expect(status).toBe(1);
  expect(stdout).toContain("Yore 1-1, is kept on this computer.");
  expect(stdout).toMatch(/sudo pacman -U \S+\/yore-desktop-1-1-any\.pkg\.tar\.zst\n$/);
  // The version that is there is no way back.
  expect(login([END_STATUS.fault], "2-1").stdout).toBe("");
}, 90_000);

/** A login on a terminal whose desktop fails as long as version 2 is there,
 *  with a user who goes back to version 1. What each desktop found when it
 *  started, as "<version> <open or locked>". */
async function goingBack(options: {
  /** The user locks the screen in the first desktop. */
  readonly locks: boolean;
  /** Version 1's own script, which knows nothing of this. */
  readonly old: boolean;
}) {
  const home = mkdtempSync(join(tmpdir(), "yore-login-"));
  made.push(home);
  const program = (name: string, script: string) => {
    writeFileSync(join(home, name), `#!/bin/sh\n${script}\n`);
    chmodSync(join(home, name), 0o755);
  };
  mkdirSync(join(home, "yore"));
  // Of a desktop before this login, which nobody took away.
  writeFileSync(join(home, "yore/locked"), "");
  writeFileSync(join(home, "version"), "2-1\n");
  writeFileSync(join(home, "replaced"), "1-1\n");
  writeFileSync(join(home, "yore-desktop-1-1-any.pkg.tar.zst"), "");
  const session = readFileSync(join(import.meta.dir, "session/yore-session"), "utf8");
  writeFileSync(join(home, "yore-session"), session);
  writeFileSync(
    join(home, "older"),
    '#!/bin/sh\nrm -f "$XDG_RUNTIME_DIR/yore/locked"\nexec yore-compositor\n',
  );
  program("pacman", `echo "yore-desktop $(cat "${home}/version")"`);
  program("pkttyagent", "exec sleep 5");
  program(
    "busctl",
    `case "$*" in
*TakeControl*) echo shown >> "${home}/console" ;;
*GoBack)
  echo 1-1 > "${home}/version"
  ${options.old ? `cp "${home}/older" "${home}/yore-session"` : ""} ;;
*Kind*) printf 's "go-back"\\ns "done"\\n' ;;
esac`,
  );
  program(
    "yore-compositor",
    `read -r lock < "$YORE_SESSION/locked"
read -r version < "${home}/version"
echo "$version $lock" >> "${home}/desktops"
${options.locks ? 'echo locked > "$YORE_SESSION/locked"' : ""}
[ "$version" = 1-1 ] || exit 70`,
  );
  chmodSync(join(home, "yore-session"), 0o755);
  let screen = "";
  const login = Bun.spawn([join(home, "yore-session")], {
    env: {
      HOME: home,
      PATH: `${home}:/usr/bin:/bin`,
      XDG_RUNTIME_DIR: home,
      XDG_STATE_HOME: home,
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/nowhere",
      YORE_KEPT_PACKAGES: home,
    },
    terminal: {
      data(terminal, data) {
        const asked = screen.includes("[Y/n] ");
        screen += new TextDecoder().decode(data);
        if (!asked && screen.includes("[Y/n] ")) terminal.write("y\n");
      },
    },
  });
  const status = await login.exited;
  login.terminal?.close();
  const desktops = readFileSync(join(home, "desktops"), "utf8").trim().split("\n");
  return { status, desktops, screen, console: readFileSync(join(home, "console"), "utf8") };
}

test("a way back starts the version before", async () => {
  const back = await goingBack({ locks: false, old: false });
  const { status, desktops, screen } = back;
  // Asked once, where it can be read.
  expect(back.console).toBe("shown\n");
  expect(screen).toContain("Go back to it?");
  expect(desktops).toEqual(["2-1 open", "2-1 open", "2-1 open", "1-1 open"]);
  expect(status).toBe(0);
}, 90_000);

test("a locked desktop is locked again after a crash, and no way back opens it", async () => {
  for (const old of [true, false]) {
    const { status, desktops } = await goingBack({ locks: true, old });
    // The login ends instead, and the next one asks for the password.
    expect(desktops).toEqual(["2-1 open", "2-1 locked", "2-1 locked"]);
    expect(status).toBe(0);
  }
}, 90_000);

test("a second login of the user leaves the first one's lock alone", () => {
  const home = mkdtempSync(join(tmpdir(), "yore-login-"));
  made.push(home);
  const script = join(import.meta.dir, "session/yore-session");
  const said = join(home, "said");
  writeFileSync(said, "");
  // The first one's desktop is locked, sees the second login come and go, and
  // crashes. A session's number may be the same: one runs in the other's window.
  writeFileSync(
    join(home, "yore-compositor"),
    `#!/bin/sh
read -r lock < "$YORE_SESSION/locked"
echo "\${SECOND:-first} $lock" >> "${said}"
[ "$lock" = open ] || exit 0
echo locked > "$YORE_SESSION/locked"
[ -z "$SECOND" ] || exit 0
SECOND=second sh "${script}"
exit 70
`,
  );
  chmodSync(join(home, "yore-compositor"), 0o755);
  const { status } = spawnSync("sh", [script], {
    timeout: 60_000,
    env: {
      HOME: home,
      PATH: `${home}:/usr/bin:/bin`,
      XDG_RUNTIME_DIR: home,
      XDG_STATE_HOME: home,
      XDG_SESSION_ID: "2",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/nowhere",
    },
  });
  expect(status).toBe(0);
  expect(readFileSync(said, "utf8").trim().split("\n")).toEqual([
    "first open",
    "second open",
    "first locked",
  ]);
  // Each takes what is its own along.
  expect(readdirSync(join(home, "yore")).filter((name) => name.startsWith("session-"))).toEqual([]);
}, 90_000);

test("a login that ends with a fault ends what it began too, and the keyring", () => {
  for (const status of [END_STATUS.fault, END_STATUS.logoff]) {
    const { asked } = session([status]);
    expect(asked.slice(0, -1)).toEqual([
      "--user stop yore-session.target",
      "--user -q is-enabled yore-netd-away.service",
      "--user stop oo7-daemon.service gnome-keyring-daemon.service",
      "--user --no-block start yore-netd-away.service",
    ]);
    expect(asked.at(-1)).toContain("--user unset-environment WAYLAND_DISPLAY");
  }
}, 90_000);

// macOS has no `flock`.
test.skipIf(!Bun.which("flock"))(
  "one that fails beside another of the user's leaves them their services",
  () => {
    const { asked, status } = session([END_STATUS.fault], {}, "", true);
    expect(status).toBe(1);
    expect(asked).toEqual([]);
  },
  90_000,
);

test("a login told to end leaves no program behind, which turning off would wait for", async () => {
  const home = mkdtempSync(join(tmpdir(), "yore-login-"));
  made.push(home);
  const started = join(home, "started");
  writeFileSync(join(home, "yore-compositor"), `#!/bin/sh\n: > "${started}"\nexec sleep 60\n`);
  chmodSync(join(home, "yore-compositor"), 0o755);
  const login = spawn("sh", [join(import.meta.dir, "session/yore-session")], {
    // A group of its own, to be asked about after it.
    detached: true,
    stdio: "ignore",
    env: {
      HOME: home,
      PATH: `${home}:/usr/bin:/bin`,
      XDG_RUNTIME_DIR: home,
      XDG_STATE_HOME: home,
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/nowhere",
    },
  });
  const ended = new Promise((next) => login.once("exit", next));
  const isLeft = () => livesInGroup(login.pid ?? 0);
  const until = async (isSo: () => boolean) => {
    for (const end = performance.now() + 5000; !isSo() && performance.now() < end; )
      await Bun.sleep(20);
  };
  await until(() => existsSync(started));
  login.kill("SIGTERM");
  await ended;
  // Its wait for a desktop that hangs is ten seconds.
  await until(() => !isLeft());
  expect(isLeft()).toBe(false);
}, 20_000);
