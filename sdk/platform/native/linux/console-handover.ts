// Whose the text console under a desktop is, when one login follows another
// (`systemctl restart greetd`, an update of it). The desktop before may still
// be ending: its login is over, and nobody waits for it. When it ends, logind
// gives the console its keyboard back, though the next desktop is on it by
// then: all that is typed, passwords too, goes to the text console as well,
// and a Ctrl+S stops it, so that the next login hangs as it writes there. So a
// desktop takes the display when the one before has gone.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

declare const Bun: { sleep(ms: number): Promise<void> };

/** yore-session ends a desktop that does not end by itself after ten seconds. */
const PATIENCE_MS = 12_000;
const LOOK_MS = 100;

const read = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    // It ended meanwhile.
    return "";
  }
};
/** The login a process is of ("35"), "" for one that is of none. */
const loginOf = (proc: string, pid: string): string =>
  /\/session-([^/]+)\.scope/.exec(read(join(proc, pid, "cgroup")))?.[1] ?? "";

/** The console of a login, "0" or "" for one that has none (over ssh). */
const consoleOf = (login: string): string => {
  const words = ["show-session", login, "--property=VTNr", "--value"];
  const { error, stdout } = spawnSync("loginctl", words, { encoding: "utf8", timeout: 2000 });
  return error ? "" : stdout.trim();
};

/** Waits, though not for ever, while a desktop of another login is still on
 *  this one's console. */
export async function consoleIsOurs(
  options: {
    readonly proc?: string;
    readonly consoleOf?: (login: string) => string;
    readonly patience?: number;
  } = {},
): Promise<void> {
  const { proc = "/proc", patience = PATIENCE_MS } = options;
  const asked = new Map<string, string>();
  const vt = (login: string) => {
    let known = asked.get(login);
    if (known === undefined) asked.set(login, (known = (options.consoleOf ?? consoleOf)(login)));
    return known;
  };
  const name = read(join(proc, "self", "comm"));
  const mine = loginOf(proc, "self");
  if (!name || !mine) return;
  // Programs a login left running keep it from closing, so what counts is the
  // desktop's own process, by its name.
  const leaving = () =>
    readdirSync(proc).some((pid) => {
      if (!/^\d+$/.test(pid) || read(join(proc, pid, "comm")) !== name) return false;
      const login = loginOf(proc, pid);
      return login !== "" && login !== mine && Number(vt(mine)) > 0 && vt(login) === vt(mine);
    });
  if (!leaving()) return;
  console.log("[console] the desktop before this one is still ending");
  const until = performance.now() + patience;
  while (performance.now() < until) {
    await Bun.sleep(LOOK_MS);
    if (leaving()) continue;
    // logind hears of it a moment later.
    await Bun.sleep(LOOK_MS);
    return;
  }
  console.warn("[console] it does not end: what is typed may reach the text console too");
}
