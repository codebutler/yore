// The login session's script (session/yore-session), over a desktop that only
// ends as it is told to.
import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { END_STATUS } from "./ending.ts";

const made: string[] = [];
afterEach(() => {
  for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true });
});

/** Runs a login whose desktops end with `statuses`, the last one over again;
 *  how many there were, and the login's own status. */
function login(...statuses: readonly number[]) {
  const { desktops, status } = session(statuses);
  return { desktops, status };
}

function session(statuses: readonly number[], own: Readonly<Record<string, string>> = {}) {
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
  const { status } = spawnSync("sh", [join(import.meta.dir, "session/yore-session")], {
    timeout: 20_000,
    env: {
      HOME: home,
      PATH: `${home}:/usr/bin:/bin`,
      XDG_RUNTIME_DIR: home,
      XDG_STATE_HOME: home,
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/nowhere",
      ...own,
    },
  });
  return {
    desktops: readFileSync(runs, "utf8").length,
    status,
    keyboard: readFileSync(join(home, "keyboard"), "utf8").trim(),
  };
}

test("it types as the computer does, and else as the text console", () => {
  const folder = mkdtempSync(join(tmpdir(), "yore-console-"));
  made.push(folder);
  const YORE_VCONSOLE = join(folder, "vconsole.conf");
  const YORE_KEYMAPS = join(folder, "map");
  const YORE_XKB_CONF = join(folder, "00-keyboard.conf");
  const files = {
    YORE_LOGIN_KEYBOARD: join(import.meta.dir, "session/login-keyboard"),
    YORE_VCONSOLE,
    YORE_KEYMAPS,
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
  writeFileSync(YORE_XKB_CONF, '  Option "XkbLayout" "cz"\n  Option "XkbVariant" "qwerty"\n');
  expect(typed("KEYMAP=sg\n")).toBe("cz/qwerty");
  // A computer without that part types by its own default.
  expect(typed("KEYMAP=sg\n", { YORE_LOGIN_KEYBOARD: "/nowhere" })).toBe("/");
});

test("a desktop that keeps failing gives the login back, whoever restarts it", () => {
  expect(login(END_STATUS.fault)).toEqual({ desktops: 3, status: 1 });
}, 30_000);

test("one the user restarts is started again as often as they like", () => {
  const { restart, logoff } = END_STATUS;
  expect(login(restart, restart, restart, restart, logoff)).toEqual({ desktops: 5, status: 0 });
}, 30_000);
