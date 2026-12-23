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
  const { status } = spawnSync("sh", [join(import.meta.dir, "session/yore-session")], {
    timeout: 20_000,
    env: {
      HOME: home,
      PATH: `${home}:/usr/bin:/bin`,
      XDG_RUNTIME_DIR: home,
      XDG_STATE_HOME: home,
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/nowhere",
    },
  });
  return { desktops: readFileSync(runs, "utf8").length, status };
}

test("a desktop that keeps failing gives the login back, whoever restarts it", () => {
  expect(login(END_STATUS.fault)).toEqual({ desktops: 3, status: 1 });
}, 30_000);

test("one the user restarts is started again as often as they like", () => {
  const { restart, logoff } = END_STATUS;
  expect(login(restart, restart, restart, restart, logoff)).toEqual({ desktops: 5, status: 0 });
}, 30_000);
