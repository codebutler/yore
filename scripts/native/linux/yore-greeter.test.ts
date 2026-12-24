// The login screen's script (session/yore-greeter), over a login screen and
// text logins that do as they are told. Whatever happens, somebody can log in:
// it ends only when a session starts.
import { afterEach, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOGIN_STATUS } from "./ending.ts";

const SCRIPT = join(import.meta.dir, "session/yore-greeter");
/** What `/bin/sh` may be: they differ in what ends a script. */
const SHELLS = [["bash", "--posix"], ["dash"]].filter(([shell = ""]) => Bun.which(shell) !== null);
if (!SHELLS.length) SHELLS.push(["/bin/sh"]);
const made: string[] = [];
afterEach(() => {
  for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe.each(SHELLS.map((shell) => [shell.join(" "), shell] as const))("%s", (_name, shell) => {
  const shown = 'echo 1 > "$2/beat"';
  const starts = `${shown}; : > "$2/started"`;

  /** A computer whose login screen does `turns`, one after another and the last
   *  one again, each a line of sh with the script's folder as `$2`. */
  function computer(options: {
    readonly turns?: readonly string[];
    /** The text logins it has, and what each does. */
    readonly tuigreet?: string | null;
    readonly agreety?: string | null;
  }) {
    const home = mkdtempSync(join(tmpdir(), "yore-greeter-"));
    made.push(home);
    const said = join(home, "said");
    writeFileSync(said, "");
    const program = (name: string, does: string) => {
      writeFileSync(join(home, name), `#!/bin/sh\n${does}\n`);
      chmodSync(join(home, name), 0o755);
    };
    program("sleep", 'exec /bin/sleep "0.0$1"');
    const { turns, tuigreet = "exit 0", agreety = "exit 0" } = options;
    if (turns)
      program(
        "yore-compositor",
        `if [ "$1" = --cancel-login ]; then echo cancel >> "${said}"; exit 0; fi
echo "screen $1 \${XKB_DEFAULT_LAYOUT}/\${XKB_DEFAULT_VARIANT}" >> "${said}"
n=$(grep -c ^screen "${said}")
[ "$n" -le ${String(turns.length)} ] || n=${String(turns.length)}
case $n in
${turns.map((turn, at) => `${String(at + 1)}) ${turn} ;;`).join("\n")}
esac`,
      );
    if (tuigreet !== null) program("tuigreet", `echo "text" >> "${said}"\n${tuigreet}`);
    if (agreety !== null) program("agreety", `echo "agreety" >> "${said}"\n${agreety}`);
    const run = join(home, "run");
    const env = {
      HOME: home,
      PATH: `${home}:/usr/bin:/bin`,
      YORE_GREETER_RUN: run,
      YORE_GREETER_STATE: join(home, "state"),
      XDG_RUNTIME_DIR: join(home, "runtime"),
      TMPDIR: home,
      YORE_MONITORS: join(home, "drm"),
    };
    return {
      home,
      run,
      env,
      /** What a monitor's socket says: `connected`, `disconnected`, `unknown`. */
      socket(name: string, is: string) {
        mkdirSync(join(home, "drm", name), { recursive: true });
        writeFileSync(join(home, "drm", name, "status"), `${is}\n`);
      },
      said: () => readFileSync(said, "utf8").trim().split("\n").filter(Boolean),
      /** Runs it to its end; what was run, and how it ended. */
      login(extra: Readonly<Record<string, string>> = {}) {
        writeFileSync(said, "");
        const { status } = spawnSync(shell[0] ?? "", [...shell.slice(1), SCRIPT], {
          timeout: 15_000,
          env: { ...env, ...extra },
        });
        return [...this.said(), status];
      },
    };
  }
  const screen = "screen --login /";

  test("it ends when a session starts, however the login screen ends", () => {
    expect(computer({ turns: [`${starts}; exit 0`] }).login()).toEqual([screen, 0]);
    expect(computer({ turns: [`${starts}; exit 70`] }).login()).toEqual([screen, 0]);
    expect(computer({ turns: [`${starts}; kill -9 $$`] }).login()).toEqual([screen, 0]);
    // One that does not leave would hold the session up.
    expect(computer({ turns: [`${starts}; exec /bin/sleep 60`] }).login()).toEqual([screen, 0]);
  });

  test("one that fails is tried once more, and then a login in text takes over", () => {
    for (const fault of ["exit 0", `${shown}; exit 0`, "exit 70", "exit 1", `${shown}; kill -9 $$`])
      expect(computer({ turns: [fault] }).login()).toEqual([screen, screen, "cancel", "text", 0]);
    // That it is to be text is only said by one that was seen.
    for (const status of Object.values(LOGIN_STATUS))
      expect(computer({ turns: [`exit ${String(status)}`] }).login()).toEqual([
        screen,
        screen,
        "cancel",
        "text",
        0,
      ]);
  }, 30_000);

  test("one that shows nothing, or stops, is ended, though it will not hear of it", () => {
    const deaf = "trap '' TERM; while :; do /bin/sleep 0.05; done";
    expect(computer({ turns: [deaf, `${starts}; exit 0`] }).login()).toEqual([screen, screen, 0]);
    expect(computer({ turns: [`${shown}; ${deaf}`] }).login()).toEqual([
      screen,
      screen,
      "cancel",
      "text",
      0,
    ]);
  }, 30_000);

  test("one that goes on is left alone", () => {
    const long = `for i in $(seq 40); do echo $i > "$2/beat"; /bin/sleep 0.03; done; ${starts}`;
    expect(computer({ turns: [long] }).login()).toEqual([screen, 0]);
  }, 30_000);

  test("after two faults the text login comes at once, until a new start", () => {
    const pc = computer({ turns: ["exit 1"] });
    expect(pc.login()).toEqual([screen, screen, "cancel", "text", 0]);
    expect(pc.login()).toEqual(["text", 0]);
    rmSync(pc.run, { recursive: true });
    expect(pc.login()).toEqual([screen, screen, "cancel", "text", 0]);
    const once = computer({
      turns: ["exit 1", `${starts}; exit 0`, "exit 1", `${starts}; exit 0`],
    });
    expect(once.login()).toEqual([screen, screen, 0]);
    expect(existsSync(join(once.run, "faults"))).toBe(false);
  });

  test("what failed a while ago is tried once more", () => {
    const pc = computer({ turns: ["exit 1"] });
    pc.login();
    const before = Date.now() / 1000 - 11 * 60;
    utimesSync(join(pc.run, "faults"), before, before);
    expect(pc.login()).toEqual([screen, "cancel", "text", 0]);
    expect(pc.login()).toEqual(["text", 0]);
  });

  test("a password is typed as on the text console, until another keyboard is chosen", () => {
    const pc = computer({
      turns: [`printf 'fr\\n\\n' > "$2/keyboard"; ${starts}`, starts],
    });
    const file = (name: string, says: string) => {
      writeFileSync(join(pc.home, name), says);
      return join(pc.home, name);
    };
    const files = {
      YORE_LOGIN_KEYBOARD: join(import.meta.dir, "session/login-keyboard"),
      YORE_XKB_CONF: join(pc.home, "none"),
      YORE_KEYBOARD: join(pc.home, "none"),
      YORE_VCONSOLE: file("vconsole.conf", "KEYMAP=sg\n"),
      YORE_KEYMAPS: file("map", "sg\tch\tpc105\tde_nodeadkeys\tterminate:x\tde-CH\n"),
    };
    expect(pc.login(files)).toEqual(["screen --login ch/de_nodeadkeys", 0]);
    expect(pc.login(files)).toEqual(["screen --login fr/", 0]);
  });

  test("the keyboard chosen last is taken over, and not again after a fault", () => {
    const pc = computer({
      turns: [
        `[ ! -e "$2/keyboard" ] || exit 70; printf 'de\\nnodeadkeys\\n' > "$2/keyboard"; ${starts}`,
        starts,
      ],
    });
    expect(pc.login()).toEqual([screen, 0]);
    expect(pc.login()).toEqual(["screen --login de/nodeadkeys", screen, 0]);
  });

  test("only a name is taken for a layout", () => {
    const pc = computer({ turns: [`printf 'a;b\\n\\n' > "$2/keyboard"; ${starts}`, starts] });
    expect(pc.login()).toEqual([screen, 0]);
    expect(pc.login()).toEqual([screen, 0]);
  });

  test("the user can ask for the text login, for this time", () => {
    const pc = computer({ turns: [`${shown}; exit ${String(LOGIN_STATUS.text)}`] });
    expect(pc.login()).toEqual([screen, "text", 0]);
    expect(pc.login()).toEqual([screen, "text", 0]);
  });

  test("with no login screen, no tuigreet, or one that fails, there is still a login", () => {
    expect(computer({}).login()).toEqual(["text", 0]);
    expect(computer({ tuigreet: null }).login()).toEqual(["agreety", 0]);
    expect(computer({ tuigreet: "exit 1" }).login()).toEqual(["text", "agreety", 0]);
    // It never ends without a session: greetd would end with it.
    const pc = computer({
      tuigreet: "exit 1",
      agreety: 'n=$(grep -c agreety "$HOME/said"); [ "$n" -ge 3 ]',
    });
    expect(pc.login()).toEqual(["text", "agreety", "text", "agreety", "text", "agreety", 0]);
  });

  test("folders it may not write are no fault", () => {
    const pc = computer({ turns: [`${starts}; exit 0`] });
    const closed = join(pc.home, "closed");
    mkdirSync(closed, { mode: 0o500 });
    const nowhere = { YORE_GREETER_RUN: join(closed, "a"), YORE_GREETER_STATE: join(closed, "b") };
    expect(pc.login(nowhere)).toEqual([screen, 0]);
    expect(pc.login({ ...nowhere, XDG_RUNTIME_DIR: join(closed, "c") })).toEqual([screen, 0]);
    // They were made while it still could.
    const there = { YORE_GREETER_RUN: closed, YORE_GREETER_STATE: closed };
    expect(pc.login(there)).toEqual([screen, 0]);
    expect(pc.login({ ...there, TMPDIR: closed, XDG_RUNTIME_DIR: closed })).toEqual(["text", 0]);
  });

  test("it asks the start-up picture for the display, and does not wait for ever", () => {
    const pc = computer({ turns: [`${starts}; exit 0`] });
    const picture = join(pc.home, "picture");
    const asks = () => {
      const did = pc.login({ YORE_HAND_OVER_RUN: picture });
      return [...did, existsSync(join(pc.run, "ready"))];
    };
    mkdirSync(picture);
    writeFileSync(join(picture, "waiting"), "");
    // One that never gives it away, and one that did.
    expect(asks()).toEqual([screen, 0, true]);
    writeFileSync(join(picture, "free"), "");
    expect(asks()).toEqual([screen, 0, true]);
    // Without one nobody is told.
    rmSync(join(picture, "waiting"));
    expect(asks()).toEqual([screen, 0, false]);
    writeFileSync(join(picture, "waiting"), "");
    const text = computer({});
    expect(text.login({ YORE_HAND_OVER_RUN: picture })).toEqual(["text", 0]);
    expect(existsSync(join(text.run, "text"))).toBe(true);
    // A display that was given away is not enough for text: the picture would
    // wipe it as it goes.
    const gone = join(pc.home, "gone");
    mkdirSync(gone);
    for (const file of ["waiting", "free"]) writeFileSync(join(gone, file), "");
    const waits = computer({});
    const said = join(waits.home, "said");
    writeFileSync(
      join(waits.home, "sleep"),
      `#!/bin/sh\necho wait >> "${said}"\n[ "$(grep -c wait "${said}")" -lt 3 ] || rm -f "${gone}/waiting"\n`,
    );
    expect(waits.login({ YORE_HAND_OVER_RUN: gone })).toEqual(["wait", "wait", "wait", "text", 0]);
  }, 30_000);

  test("with no monitor there is a login in text, and Yore's once one comes", async () => {
    const pc = computer({ turns: [`${starts}; exit 0`], tuigreet: "exec /bin/sleep 60" });
    pc.socket("card0-HDMI-A-1", "disconnected");
    pc.socket("card0-DP-1", "disconnected");
    pc.socket("card0-Writeback-1", "unknown");
    const script = spawn(shell[0] ?? "", [...shell.slice(1), SCRIPT], { env: pc.env });
    const ended = new Promise((resolve) => script.on("exit", resolve));
    while (!pc.said().includes("text")) await Bun.sleep(5);
    await Bun.sleep(100);
    expect(pc.said()).toEqual(["text"]);
    pc.socket("card0-DP-1", "connected");
    expect(await ended).toBe(0);
    // It was no fault, and what the text login had begun is called off.
    expect(pc.said()).toEqual(["text", "cancel", screen]);
    expect(existsSync(join(pc.run, "faults"))).toBe(false);
  });

  test("who logs in with no monitor is in, and a socket that cannot say is tried", () => {
    const pc = computer({ turns: [`${starts}; exit 0`] });
    pc.socket("card0-HDMI-A-1", "disconnected");
    expect(pc.login()).toEqual(["text", 0]);
    pc.socket("card0-VGA-1", "unknown");
    expect(pc.login()).toEqual([screen, 0]);
  });

  test("with no monitor, what fails is not taken again, and Yore's comes last", () => {
    const turns = [`${starts}; exit 0`];
    const alone = (options: Parameters<typeof computer>[0]) => {
      const pc = computer({ turns, ...options });
      pc.socket("card0-HDMI-A-1", "disconnected");
      return pc.login();
    };
    expect(alone({ tuigreet: "exit 1" })).toEqual(["text", "cancel", "agreety", 0]);
    expect(alone({ tuigreet: "exit 1", agreety: "exit 1" })).toEqual([
      "text",
      "cancel",
      "agreety",
      "cancel",
      screen,
      0,
    ]);
    expect(alone({ tuigreet: null, agreety: null })).toEqual([screen, 0]);
  }, 30_000);

  test("greetd being stopped between two login screens starts no other", async () => {
    const pc = computer({ turns: ["exit 70", `${shown}; exec /bin/sleep 60`] });
    // It waits a while after the first fault.
    writeFileSync(
      join(pc.home, "sleep"),
      `#!/bin/sh\n[ "$1" != 5 ] || : > "${pc.home}/waits"\nexec /bin/sleep "0.$1"\n`,
    );
    const script = spawn(shell[0] ?? "", [...shell.slice(1), SCRIPT], { env: pc.env });
    const ended = new Promise((resolve) => script.on("exit", resolve));
    while (!existsSync(join(pc.home, "waits"))) await Bun.sleep(5);
    script.kill("SIGTERM");
    expect(await ended).toBe(0);
    expect(pc.said()).toEqual([screen]);
  });

  test("greetd being stopped stops it, with the login screen", async () => {
    const pc = computer({ turns: [`${shown}; exec /bin/sleep 60`] });
    const script = spawn(shell[0] ?? "", [...shell.slice(1), SCRIPT], { env: pc.env });
    const ended = new Promise((resolve) => script.on("exit", resolve));
    while (!existsSync(join(pc.run, "beat"))) await Bun.sleep(5);
    script.kill("SIGTERM");
    expect(await ended).toBe(0);
    expect(pc.said()).toEqual([screen]);
  });
});
