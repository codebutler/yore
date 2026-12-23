// A program in a scope of its own, which the user's service manager keeps: one
// that runs away takes nothing else with it.
import { execFile } from "node:child_process";

/** The scope unit a program runs in (systemd's desktop environment names:
 *  `app-<launcher>-<id>-<random>.scope`). */
export function scopeName(id: string, random: string): string {
  const escaped = id.replace(
    /[^A-Za-z0-9:_.]/g,
    (char) => `\\x${(char.codePointAt(0) ?? 0).toString(16).padStart(2, "0")}`,
  );
  return `app-yore-${escaped}-${random}.scope`;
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
