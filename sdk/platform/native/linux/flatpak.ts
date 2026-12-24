// Programs that came with Flatpak, as their `.desktop` files show them: which
// they are, how much they keep, and how one is uninstalled. Each starts in a
// sandbox of its own by the command its file names (`flatpak run`).
import { execFile } from "node:child_process";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { DesktopEntry } from "./desktop-entry.ts";

/** Where Flatpak puts the files of what is installed for everybody. */
export const FLATPAK_SYSTEM = "/var/lib/flatpak";
const EXPORTED = "/exports/share/applications/";

export interface FlatpakProgram {
  /** Its id (`org.gimp.GIMP`). */
  readonly id: string;
  /** What Flatpak calls exactly this one: `app/<id>/<arch>/<branch>`, the last
   *  two left out where its file does not say. */
  readonly ref: string;
  /** For whom it is installed. */
  readonly scope: "user" | "system";
}

const ID = /^[A-Za-z_][\w-]*(?:\.[\w-]+)+$/;
const PART = /^[\w.-]+$/;

/** The Flatpak program that `entry` starts; null for any other, and for one
 *  of an installation that an administrator keeps elsewhere. */
export function flatpakProgram(
  { file = "", exec, extra }: Pick<DesktopEntry, "file" | "exec" | "extra">,
  /** The user's data folder. */
  data: string,
): FlatpakProgram | null {
  const id = extra["X-Flatpak"] ?? "";
  const at = file.indexOf(EXPORTED);
  // The key alone is no proof: anybody may write it into a file of their own.
  if (!ID.test(id) || at < 0) return null;
  const root = file.slice(0, at);
  const scope = root === join(data, "flatpak") ? "user" : root === FLATPAK_SYSTEM ? "system" : null;
  if (!scope) return null;
  const said = (name: string) => {
    const value = new RegExp(`\\s--${name}=(\\S+)`).exec(exec)?.[1] ?? "";
    return PART.test(value) ? value : "";
  };
  const [arch, branch] = [said("arch"), said("branch")];
  return { id, ref: `app/${id}/${arch}/${branch}`.replace(/\/+$/, ""), scope };
}

/** Where a Flatpak program keeps its own. */
export const flatpakData = (home: string, id: string): string => join(home, ".var/app", id);

/** What `folder` and all in it take, links not followed; 0 where there is none. */
export async function sizeOfFolder(folder: string): Promise<number> {
  let bytes = 0;
  const waiting = [folder];
  for (let at = waiting.pop(); at !== undefined; at = waiting.pop()) {
    const items = await readdir(at, { withFileTypes: true }).catch(() => []);
    for (const item of items) {
      const path = join(at, item.name);
      if (item.isDirectory()) waiting.push(path);
      else bytes += (await lstat(path).catch(() => null))?.size ?? 0;
    }
  }
  return bytes;
}

export type RunFlatpak = (args: readonly string[]) => Promise<string>;

/** Runs `flatpak`; rejects with what it said was wrong. */
export function flatpakRunner(environment: () => Record<string, string>): RunFlatpak {
  return (args) =>
    new Promise((resolve, reject) => {
      const child = execFile(
        "flatpak",
        [...args],
        // Its words are read here, and shown.
        { env: { ...environment(), LC_ALL: "C.UTF-8" }, maxBuffer: 8 * 1024 * 1024 },
        (error, out, said) => {
          if (!error) {
            resolve(out);
            return;
          }
          const lines = said.split("\n").filter((line) => line.trim());
          const why = (lines.filter((line) => /^error:/i.test(line)).at(-1) ?? lines.at(-1) ?? "")
            .replace(/^error:\s*/i, "")
            .trim();
          reject(new Error(why || error.message, { cause: error }));
        },
      );
      child.stdin?.end();
    });
}

/** Whether one of its programs runs now. */
export async function flatpakRuns(run: RunFlatpak, id: string): Promise<boolean> {
  const running = await run(["ps", "--columns=application"]).catch(() => "");
  return running.split("\n").some((line) => line.trim() === id);
}

/** Uninstalls `program`, and with `data` what it kept for the user too. One
 *  installed for everybody needs an administrator: polkit asks. */
export async function uninstallFlatpak(
  run: RunFlatpak,
  { ref, scope }: FlatpakProgram,
  { data }: { readonly data: boolean },
): Promise<void> {
  // Not `--noninteractive`: that forbids polkit to ask, too.
  await run(["uninstall", `--${scope}`, "--assumeyes", ...(data ? ["--delete-data"] : []), ref]);
}

/** Whether `error` says no more than that the user did not allow it. */
export const wasNotAllowed = (error: unknown): boolean =>
  error instanceof Error && /not allowed for user|authoriz|dismissed/i.test(error.message);
