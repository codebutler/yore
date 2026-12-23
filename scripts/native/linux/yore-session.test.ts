// The login session's script (session/yore-session), over a desktop that only
// ends as it is told to.
import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { END_STATUS } from "./ending.ts";

const made: string[] = [];
afterEach(() => {
  for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true });
});

/** Runs a login whose desktops end with `statuses`, the last one over again;
 *  how many there were, and the login's own status. */
function login(statuses: readonly number[], before = "") {
  const home = mkdtempSync(join(tmpdir(), "yore-login-"));
  made.push(home);
  const runs = join(home, "runs");
  writeFileSync(runs, "");
  const desktop = join(home, "yore-compositor");
  writeFileSync(
    desktop,
    `#!/bin/sh
echo >> "${runs}"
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
  const { status, stdout } = spawnSync("sh", [join(import.meta.dir, "session/yore-session")], {
    timeout: 20_000,
    env: {
      HOME: home,
      PATH: `${home}:/usr/bin:/bin`,
      XDG_RUNTIME_DIR: home,
      XDG_STATE_HOME: home,
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/nowhere",
      YORE_KEPT_PACKAGES: kept,
    },
    encoding: "utf8",
  });
  return { desktops: readFileSync(runs, "utf8").length, status, stdout };
}

test("a desktop that keeps failing gives the login back, whoever restarts it", () => {
  expect(login([END_STATUS.fault])).toEqual({ desktops: 3, status: 1, stdout: "" });
}, 30_000);

test("one the user restarts is started again as often as they like", () => {
  const { restart, logoff } = END_STATUS;
  expect(login([restart, restart, restart, restart, logoff])).toEqual({
    desktops: 5,
    status: 0,
    stdout: "",
  });
}, 30_000);

test("one that does not start says how to go back, and waits for nobody it cannot ask", () => {
  const { status, stdout } = login([END_STATUS.fault], "1-1");
  expect(status).toBe(1);
  expect(stdout).toContain("Yore 1-1, is kept on this computer.");
  expect(stdout).toMatch(/sudo pacman -U \S+\/yore-desktop-1-1-any\.pkg\.tar\.zst\n$/);
  // The version that is there is no way back.
  expect(login([END_STATUS.fault], "2-1").stdout).toBe("");
}, 30_000);
