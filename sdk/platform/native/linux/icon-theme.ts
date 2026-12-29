// Finding a program's icon by name (the freedesktop.org Icon Theme
// Specification): the theme the user picked, those it builds on, `hicolor`,
// then loose pictures.
import { readFileSync, statSync, type Stats } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { isNear } from "./near-files.ts";

/** An icon on a file system that may never answer. */
export const FAR = Symbol("far");

/** No icon is this big. */
const MOST_BYTES = 4 * 1024 * 1024;

/** Whether `path` is a file that can be read to its end. Other programs name
 *  these, and a pipe or a device would hold the desktop up for ever. */
const isPicture = (found: Stats | undefined): boolean =>
  !!found?.isFile() && found.size <= MOST_BYTES;

/** What a search asks of a file: whether it is a picture or a folder (a
 *  boolean answers), or its text (null: none). Whoever runs the search answers,
 *  and so says whether anything waits for it. */
interface Question {
  readonly path: string;
  readonly want: "picture" | "folder" | "text";
}
type Search<T> = Generator<Question, T, boolean | string | null>;

function* isThere(path: string, want: "picture" | "folder"): Search<boolean> {
  return (yield { path, want }) === true;
}
function* textOf(path: string): Search<string | null> {
  const text = yield { path, want: "text" };
  return typeof text === "string" ? text : null;
}

/** Runs `search` at once. */
function searchNow<T>(search: Search<T>): T {
  let step = search.next();
  while (!step.done) {
    const { path, want } = step.value;
    let answer: boolean | string | null = null;
    try {
      const found = statSync(path, { throwIfNoEntry: false });
      if (want === "folder") answer = found?.isDirectory() ?? false;
      else if (isPicture(found)) answer = want === "text" ? readFileSync(path, "utf8") : true;
    } catch {
      // Not one that can be read.
    }
    step = search.next(answer);
  }
  return step.value;
}

/** Runs `search` with nobody waiting for a file; null once `ended`. */
async function searchAside<T>(search: Search<T>, ended: AbortSignal): Promise<T | null> {
  let step = search.next();
  while (!step.done) {
    const { path, want } = step.value;
    const found = await stat(path).catch(() => undefined);
    let answer: boolean | string | null = null;
    if (want === "folder") answer = found?.isDirectory() ?? false;
    else if (isPicture(found))
      answer = want === "text" ? await readFile(path, "utf8").catch(() => null) : true;
    if (ended.aborted) return null;
    step = search.next(answer);
  }
  return step.value;
}

interface ThemeFolder {
  readonly path: string;
  readonly size: number;
  readonly min: number;
  readonly max: number;
  readonly scale: number;
}
interface Theme {
  readonly inherits: readonly string[];
  readonly folders: readonly ThemeFolder[];
}

export function parseTheme(source: string): Theme {
  const groups = new Map<string, Map<string, string>>();
  let group = new Map<string, string>();
  for (const line of source.split("\n")) {
    const header = /^\[(.+)\]\s*$/.exec(line);
    if (header?.[1]) {
      group = new Map();
      groups.set(header[1], group);
      continue;
    }
    const at = line.indexOf("=");
    if (at > 0 && !line.startsWith("#"))
      group.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }
  const main = groups.get("Icon Theme");
  const names = (key: string) => (main?.get(key) ?? "").split(",").filter(Boolean);
  return {
    inherits: names("Inherits"),
    folders: [...names("Directories"), ...names("ScaledDirectories")].flatMap((path) => {
      const folder = groups.get(path);
      if (!folder) return [];
      const size = Number(folder.get("Size") ?? 0);
      const type = folder.get("Type") ?? "Threshold";
      const near = Number(folder.get("Threshold") ?? 2);
      return [
        {
          path,
          size,
          scale: Number(folder.get("Scale") ?? 1),
          min: type === "Scalable" ? Number(folder.get("MinSize") ?? size) : size - near,
          max: type === "Scalable" ? Number(folder.get("MaxSize") ?? size) : size + near,
        },
      ];
    }),
  };
}

/** Finds icons in the `icons` and `pixmaps` folders of `dataFolders` (and
 *  `~/.icons`), most important first. `theme` is the user's. */
export function createIconTheme(options: {
  readonly dataFolders: readonly string[];
  readonly home: string;
  readonly theme: string;
}) {
  const roots = [
    join(options.home, ".icons"),
    ...options.dataFolders.map((folder) => join(folder, "icons")),
  ];
  const themes = new Map<string, Theme | null>();
  function* themeOf(name: string, extra: readonly string[]): Search<Theme | null> {
    // A program's own is nobody else's.
    for (const root of extra) {
      const text = yield* textOf(join(root, name, "index.theme"));
      if (text !== null) return parseTheme(text);
    }
    const known = themes.get(name);
    if (known !== undefined) return known;
    let theme: Theme | null = null;
    for (const root of roots) {
      const text = yield* textOf(join(root, name, "index.theme"));
      if (text === null) continue;
      theme = parseTheme(text);
      break;
    }
    themes.set(name, theme);
    return theme;
  }
  function* inFolder(folder: string, name: string): Search<string | null> {
    for (const type of ["svg", "png"]) {
      const file = join(folder, `${name}.${type}`);
      if (yield* isThere(file, "picture")) return file;
    }
    return null;
  }
  function* inTheme(
    themeName: string,
    name: string,
    size: number,
    extra: readonly string[],
    from: readonly string[],
    seen: Set<string>,
  ): Search<string | null> {
    if (seen.has(themeName)) return null;
    seen.add(themeName);
    const theme = yield* themeOf(themeName, extra);
    if (!theme) return null;
    const off = (folder: ThemeFolder) =>
      size < folder.min * folder.scale
        ? folder.min * folder.scale - size
        : size > folder.max * folder.scale
          ? // A picture made larger looks worse than one made smaller.
            (size - folder.max * folder.scale) * 4
          : 0;
    const places: string[] = [];
    for (const root of from) if (yield* isThere(join(root, themeName), "folder")) places.push(root);
    const folders = places.length ? [...theme.folders].sort((a, b) => off(a) - off(b)) : [];
    for (const folder of folders)
      for (const root of places) {
        const found = yield* inFolder(join(root, themeName, folder.path), name);
        if (found) return found;
      }
    for (const parent of theme.inherits) {
      const found = yield* inTheme(parent, name, size, extra, from, seen);
      if (found) return found;
    }
    return null;
  }
  /** Looks for it `from` these folders, of which `extra` are the program's. */
  function* search(
    name: string,
    size: number,
    extra: readonly string[],
    from: readonly string[],
  ): Search<string | null> {
    if (isAbsolute(name)) return (yield* isThere(name, "picture")) ? name : null;
    if (!name || name.includes("/")) return null;
    const seen = new Set<string>();
    for (const theme of [options.theme, "hicolor"]) {
      const themed = yield* inTheme(theme, name, size, extra, from, seen);
      if (themed) return themed;
    }
    for (const loose of from) {
      const found = yield* inFolder(loose, name);
      if (found) return found;
    }
    return null;
  }
  const near = (name: string, size: number, extra: readonly string[]) => {
    const from = [...extra, ...roots];
    const found = searchNow(search(name, size, extra, from));
    if (found || isAbsolute(name) || name.includes("/")) return found;
    for (const folder of options.dataFolders) {
      const loose = searchNow(inFolder(join(folder, "pixmaps"), name));
      if (loose) return loose;
    }
    return null;
  };
  return {
    /** The file of icon `name` for a picture `size` pixels wide; `folder` is
     *  one the program keeps icons of its own in. `FAR`: what the program
     *  names may never answer, so it is `findAside`'s to look for. */
    find(name: string, size: number, folder = ""): string | null | typeof FAR {
      if (isAbsolute(name)) return isNear(name) ? near(name, size, []) : FAR;
      if (isAbsolute(folder) && !isNear(folder)) return FAR;
      return near(name, size, isAbsolute(folder) ? [folder] : []);
    },
    /** The same, with nothing of the desktop waiting for what is far. */
    async findAside(
      name: string,
      size: number,
      folder: string,
      ended: AbortSignal,
    ): Promise<string | null> {
      const own = isAbsolute(folder) ? [folder] : [];
      const found = await searchAside(search(name, size, own, own), ended);
      return found ?? (ended.aborted || isAbsolute(name) ? null : near(name, size, []));
    },
  };
}
export type IconTheme = ReturnType<typeof createIconTheme>;
