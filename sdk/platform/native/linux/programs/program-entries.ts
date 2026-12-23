// The name and the icon of a program that an app of Yore's starts and that
// knows neither: a game in an emulator. It is what any program has on Linux, a
// `.desktop` file, here in the user's own folder. The desktop (Yore's or
// another) finds it by the `app_id` the window says, the Start menu shows it,
// and starting it starts the game through the app.
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { desktopEntryText, parseDesktopEntry } from "../desktop-entry.ts";
import { programName } from "../made-apps.ts";

export interface ProgramEntry {
  /** What its windows give as their `app_id`, from `entryId`. */
  readonly id: string;
  /** What they give instead, for a program that names itself. */
  readonly windowId?: string;
  readonly name: string;
  readonly comment?: string;
  readonly exec: readonly string[];
  /** One of Yore's glyphs (`px-…`), for one without a picture. */
  readonly icon: string;
  /** A picture of its own: a path, or an icon's name. */
  readonly picture?: string;
  /** Shown in the menus; else it only names the window. */
  readonly menu: boolean;
  readonly categories?: readonly string[];
  /** Its windows are called by its name, whatever they say themselves. */
  readonly titled?: boolean;
}

/** The app that keeps the entry. */
const KEEPER = "X-Yore-Kept-By";

/** The id of what `app` starts under the name `program`: `dosbox.keen`. It is
 *  none of Yore's own, which begin with `computer.yore.`. */
export function entryId(app: string, program: string): string {
  return `${programName(app)}.${programName(program).replaceAll(".", "-")}`;
}

/** The entries `app` keeps in the user's `applications` folder (`data`:
 *  `$XDG_DATA_HOME`). */
export function programEntries(data: string, app: string) {
  const folder = join(data, "applications");
  const text = (entry: ProgramEntry) => {
    if (!entry.id.startsWith(`${programName(app)}.`))
      throw new Error(`${entry.id} is not one of ${app}'s`);
    return desktopEntryText({
      name: entry.name,
      exec: entry.exec,
      ...(entry.comment ? { comment: entry.comment } : {}),
      icon: entry.picture ?? `computer.yore.${app}`,
      ...(entry.menu ? {} : { noDisplay: true }),
      ...(entry.categories ? { categories: entry.categories } : {}),
      startupWmClass: entry.windowId ?? entry.id,
      extra: {
        ...(entry.picture ? {} : { "X-Yore-Icon": entry.icon }),
        ...(entry.titled ? { "X-Yore-Titled": "true" } : {}),
        [KEEPER]: app,
      },
    });
  };
  const read = (path: string) => readFile(path, "utf8").catch(() => null);
  const isKept = (body: string | null) =>
    body !== null && parseDesktopEntry("", body)?.extra[KEEPER] === app;
  return {
    /** Leaves exactly `entries` there. Only what changed is written: every
     *  desktop reads the folder again when something is. */
    async put(entries: readonly ProgramEntry[]): Promise<void> {
      const wanted = new Map(entries.map((entry) => [`${entry.id}.desktop`, text(entry)]));
      await mkdir(folder, { recursive: true });
      for (const [name, body] of wanted) {
        const path = join(folder, name);
        const now = await read(path);
        if (now === body) continue;
        if (now !== null && !isKept(now)) throw new Error(`${path} is another program's`);
        await writeFile(`${path}.new`, body);
        await rename(`${path}.new`, path);
      }
      for (const name of await readdir(folder)) {
        if (wanted.has(name) || !name.startsWith(`${programName(app)}.`)) continue;
        if (name.endsWith(".desktop") && isKept(await read(join(folder, name))))
          await rm(join(folder, name), { force: true });
      }
    },
  };
}
