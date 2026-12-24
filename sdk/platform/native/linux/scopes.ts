// Programs in systemd scopes of their own: how the desktop starts every
// program, and how an app starts the engine it stands on. A program that runs
// away takes nothing else with it, and all it started ends with its scope.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { isNear } from "./near-files.ts";

/** The scope unit a program runs in (systemd's desktop environment names:
 *  `app-<launcher>-<id>-<random>.scope`). The desktop is `yore`. An app that
 *  starts a program for one of its own menu entries is another launcher:
 *  the desktop started the app itself in a scope with that entry's id. */
export function scopeName(
  id: string,
  random: string,
  launcher: "yore" | "yoreguest" = "yore",
): string {
  const escaped = id.replace(
    /[^A-Za-z0-9:_.]/g,
    (char) => `\\x${(char.codePointAt(0) ?? 0).toString(16).padStart(2, "0")}`,
  );
  return `app-${launcher}-${escaped}-${random}.scope`;
}

/** The arguments of a `systemd-run` of release `systemd` that starts `command`
 *  in a scope of its own, called `unit`. */
export function scopeArguments(
  unit: string,
  description: string,
  command: readonly string[],
  systemd: number,
  /** What the scope holds the program to (`MemoryMax=…`). */
  properties: readonly string[] = [],
): string[] {
  return [
    "--user",
    "--scope",
    "--collect",
    "--quiet",
    // A `$` in a file's name is no variable. Releases that would read it as
    // one have the option; older ones do not know it, and never did.
    ...(systemd >= 254 ? ["--expand-environment=no"] : []),
    "--slice=app.slice",
    `--unit=${unit}`,
    ...properties.map((property) => `--property=${property}`),
    `--description=${description}`,
    "--",
    ...command,
  ];
}

const releases = new Map<string, Promise<number>>();
/** The release of the `systemd-run` at `program`; 0 when it does not say. */
export function systemdRelease(program: string): Promise<number> {
  let asked = releases.get(program);
  if (!asked) {
    asked = new Promise((resolve) => {
      execFile(program, ["--version"], { timeout: 5000 }, (_error, out) => {
        resolve(Number(/^systemd (\d+)/.exec(out)?.[1] ?? 0));
      });
    });
    releases.set(program, asked);
  }
  return asked;
}

export function findExecutable(name: string, path: string): string | null {
  // Whether one that is far is there shows when it starts.
  if (name.includes("/")) return !isNear(name) || existsSync(name) ? name : null;
  for (const folder of path.split(":")) {
    const candidate = join(folder || ".", name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** Whether process `pid` still runs. */
export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
