// An app made in Wrench, installed for the user as any program is: an
// executable in `~/.local/bin` (the project itself, which `yore-wap` runs), a
// `.desktop` file, an icon, and a launcher on the desktop.
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AppInstallerHost, InstalledMadeApp } from "../../app-installer.ts";
import { desktopEntryText, parseDesktopEntry } from "./desktop-entry.ts";
import type { XdgFolders } from "./xdg.ts";

export const SHEBANG = "#!/usr/bin/env yore-wap\n";
const PREFIX = "computer.yore.wap.";
const SOURCE = "X-Yore-Source";

/** The name of a program's file: what a shell needs no quotes for. */
export function programName(id: string): string {
  const name = id
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|-+$/g, "");
  if (!name) throw new Error(`“${id}” names no program.`);
  return name;
}

export function linuxAppInstaller(options: {
  readonly folders: Pick<XdgFolders, "home" | "data" | "user">;
  /** The picture of a glyph, an SVG. */
  readonly picture: (icon: string) => Promise<string | null>;
  /** The menu specification's categories of a Start menu folder. */
  readonly categories: (category: string) => readonly string[];
  /** Whether a command of this name is another program's. */
  readonly taken: (name: string) => boolean;
  /** The Wrench apps the system came with, whose projects can be read. */
  readonly shipped?: () => readonly InstalledMadeApp[];
}): AppInstallerHost {
  const { folders } = options;
  const bin = join(folders.home, ".local/bin");
  const applications = join(folders.data, "applications");
  const files = (name: string, label = name) => ({
    program: join(bin, name),
    entry: join(applications, `${PREFIX}${name}.desktop`),
    icon: join(folders.data, "icons/hicolor/scalable/apps", `${PREFIX}${name}.svg`),
    libraries: join(folders.data, "yore/wap", `${name}.libraries.json`),
    dictionary: join(folders.data, "yore/wap", `${name}.scripting.json`),
    launcher: join(folders.user.desktop, `${label.replaceAll("/", "-")}.desktop`),
  });
  /** Writes whole or not at all: a program half written may be run. */
  const put = async (path: string, body: string, mode = 0o644) => {
    await mkdir(dirname(path), { recursive: true });
    const next = `${path}.new`;
    await writeFile(next, body, { mode });
    await chmod(next, mode);
    await rename(next, path);
  };
  /** The launchers on the desktop that point at `entry`. */
  const launchersOf = async (entry: string) => {
    const names = await readdir(folders.user.desktop).catch(() => []);
    const found: string[] = [];
    for (const name of names) {
      const path = join(folders.user.desktop, name);
      if ((await readlink(path).catch(() => null)) === entry) found.push(path);
    }
    return found;
  };
  const read = async (name: string): Promise<InstalledMadeApp | null> => {
    const at = files(name);
    const text = await readFile(at.entry, "utf8").catch(() => null);
    const entry = text === null ? null : parseDesktopEntry(`${PREFIX}${name}`, text);
    if (!entry) return null;
    return {
      id: name,
      appId: `wap.${name}`,
      path: at.program,
      label: entry.name,
      icon: entry.extra["X-Yore-Icon"] ?? "px-wrench",
      description: entry.comment ?? "",
      source: entry.extra[SOURCE] ?? "",
      onDesktop: (await launchersOf(at.entry)).length > 0,
    };
  };
  const host: AppInstallerHost = {
    async list() {
      const names = (await readdir(applications).catch(() => []))
        .filter((name) => name.startsWith(PREFIX) && name.endsWith(".desktop"))
        .map((name) => name.slice(PREFIX.length, -".desktop".length));
      return [
        ...(await Promise.all(names.map(read))).filter((app) => app !== null),
        ...(options.shipped?.() ?? []),
      ];
    },
    async install(app) {
      const name = programName(app.id);
      const at = files(name, app.label);
      if (options.taken(name) && !(await read(name)))
        throw new Error(`The name ${name} is taken by another program. Choose another name.`);
      await put(at.libraries, JSON.stringify(app.libraries));
      await put(at.program, SHEBANG + app.body, 0o755);
      const scripted = Object.keys(app.dictionary ?? {}).length > 0;
      if (scripted) await put(at.dictionary, JSON.stringify(app.dictionary));
      else await rm(at.dictionary, { force: true });
      const picture = await options.picture(app.icon);
      if (picture) await put(at.icon, picture);
      await put(
        at.entry,
        desktopEntryText({
          name: app.label,
          ...(app.description ? { comment: app.description } : {}),
          exec: ["yore-wap", at.program, "%U"],
          icon: picture ? `${PREFIX}${name}` : "computer.yore.wrench",
          ...(app.startMenu ? {} : { noDisplay: true }),
          categories: options.categories(app.category),
          keywords: app.keywords ?? [],
          startupWmClass: `${PREFIX}${name}`,
          extra: {
            "X-Yore-Icon": app.icon,
            "X-Yore-Category": app.category,
            [SOURCE]: app.source,
            ...(scripted ? { "X-Yore-Dictionary": at.dictionary } : {}),
          },
        }),
      );
      for (const old of await launchersOf(at.entry))
        if (!app.onDesktop || old !== at.launcher) await rm(old, { force: true });
      if (app.onDesktop)
        await symlink(at.entry, at.launcher).catch((error: unknown) => {
          if ((error as { code?: unknown }).code !== "EEXIST") throw error;
        });
      const made = await read(name);
      if (!made) throw new Error(`${app.label} was not installed`);
      return made;
    },
    async uninstall(id) {
      const at = files(programName(id));
      for (const launcher of await launchersOf(at.entry)) await rm(launcher, { force: true });
      for (const path of [at.entry, at.program, at.icon, at.libraries, at.dictionary])
        await rm(path, { force: true });
    },
  };
  return host;
}
