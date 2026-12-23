// The freedesktop.org base folders and the user's named ones, read from the
// environment and `user-dirs.dirs` as every other Linux program reads them.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface XdgFolders {
  readonly home: string;
  /** `$XDG_CONFIG_HOME` (`~/.config`). */
  readonly config: string;
  /** `$XDG_CONFIG_DIRS`, most important first. */
  readonly configDirs: readonly string[];
  /** `$XDG_CACHE_HOME` (`~/.cache`). */
  readonly cache: string;
  /** `$XDG_DATA_HOME` (`~/.local/share`). */
  readonly data: string;
  /** `$XDG_DATA_DIRS`, most important first. */
  readonly dataDirs: readonly string[];
  /** `$XDG_CACHE_HOME` (`~/.cache`). */
  readonly cache: string;
  /** `$XDG_RUNTIME_DIR`, or null outside a session. */
  readonly runtime: string | null;
  /** The user's own folders. */
  readonly user: Readonly<
    Record<
      "desktop" | "documents" | "music" | "movies" | "pictures" | "downloads" | "shared",
      string
    >
  >;
}

type Environment = Readonly<Record<string, string | undefined>>;

/** An absolute path from the environment; the specification says a relative
 *  one is ignored. */
function absolute(value: string | undefined): string | null {
  return value?.startsWith("/") ? value : null;
}

/** The folders `user-dirs.dirs` names (`XDG_DESKTOP_DIR="$HOME/Desktop"`). */
export function parseUserDirs(text: string, home: string): Record<string, string> {
  const folders: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const match = /^\s*XDG_([A-Z]+)_DIR\s*=\s*"((?:[^"\\]|\\.)*)"\s*$/.exec(line);
    if (!match?.[1] || match[2] === undefined) continue;
    const value = match[2].replace(/\\(.)/g, "$1");
    const path =
      value === "$HOME" || value === "$HOME/"
        ? home
        : value.startsWith("$HOME/")
          ? join(home, value.slice("$HOME/".length))
          : value;
    if (path.startsWith("/")) folders[match[1]] = path;
  }
  return folders;
}

export function xdgFolders(environment: Environment, home: string): XdgFolders {
  const config = absolute(environment["XDG_CONFIG_HOME"]) ?? join(home, ".config");
  let named: Record<string, string> = {};
  try {
    named = parseUserDirs(readFileSync(join(config, "user-dirs.dirs"), "utf8"), home);
  } catch (error) {
    // No file: the usual names.
    if ((error as { code?: unknown }).code !== "ENOENT") throw error;
  }
  const listed = (name: string) =>
    (environment[name] ?? "").split(":").filter((path) => path.startsWith("/"));
  const dataDirs = listed("XDG_DATA_DIRS");
  const configDirs = listed("XDG_CONFIG_DIRS");
  return {
    home,
    config,
    configDirs: configDirs.length ? configDirs : ["/etc/xdg"],
    cache: absolute(environment["XDG_CACHE_HOME"]) ?? join(home, ".cache"),
    data: absolute(environment["XDG_DATA_HOME"]) ?? join(home, ".local/share"),
    dataDirs: dataDirs.length ? dataDirs : ["/usr/local/share", "/usr/share"],
    cache: absolute(environment["XDG_CACHE_HOME"]) ?? join(home, ".cache"),
    runtime: absolute(environment["XDG_RUNTIME_DIR"]),
    user: {
      desktop: named["DESKTOP"] ?? join(home, "Desktop"),
      documents: named["DOCUMENTS"] ?? join(home, "Documents"),
      music: named["MUSIC"] ?? join(home, "Music"),
      movies: named["VIDEOS"] ?? join(home, "Videos"),
      pictures: named["PICTURES"] ?? join(home, "Pictures"),
      downloads: named["DOWNLOAD"] ?? join(home, "Downloads"),
      shared: named["PUBLICSHARE"] ?? join(home, "Public"),
    },
  };
}

/** Makes the user's folders that are not there, the Trash with them: a new
 *  account has none. One that cannot be made (on a disk that is not in) is
 *  left out. */
export function makeUserFolders({ user, data }: XdgFolders): void {
  const trash = ["files", "info"].map((part) => join(data, "Trash", part));
  for (const folder of [...Object.values(user), ...trash])
    try {
      // What was thrown away is nobody else's to read.
      mkdirSync(folder, { recursive: true, mode: trash.includes(folder) ? 0o700 : 0o777 });
    } catch (error) {
      console.warn("[linux] a folder of yours could not be made:", String(error));
    }
}
