// Finding a program's icon by name (the freedesktop.org Icon Theme
// Specification): the theme the user picked, those it builds on, `hicolor`,
// then loose pictures.
import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { isNear } from "./near-files.ts";

/** No icon is this big. */
const MOST_BYTES = 4 * 1024 * 1024;

/** Whether `path` is a file that can be read to its end. Other programs name
 *  these, and a pipe or a device would hold the desktop up for ever. */
function isPicture(path: string): boolean {
  const found = statSync(path, { throwIfNoEntry: false });
  return !!found?.isFile() && found.size <= MOST_BYTES;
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
  const themeOf = (name: string, extra: readonly string[]): Theme | null => {
    const known = themes.get(name);
    if (known !== undefined && !extra.length) return known;
    for (const root of [...extra, ...roots]) {
      const index = join(root, name, "index.theme");
      if (!isPicture(index)) continue;
      try {
        const theme = parseTheme(readFileSync(index, "utf8"));
        themes.set(name, theme);
        return theme;
      } catch {
        // Not one that can be read.
      }
    }
    themes.set(name, null);
    return null;
  };
  const inFolder = (folder: string, name: string): string | null => {
    for (const type of ["svg", "png"]) {
      const file = join(folder, `${name}.${type}`);
      if (isPicture(file)) return file;
    }
    return null;
  };
  const inTheme = (
    themeName: string,
    name: string,
    size: number,
    extra: readonly string[],
    seen: Set<string>,
  ): string | null => {
    if (seen.has(themeName)) return null;
    seen.add(themeName);
    const theme = themeOf(themeName, extra);
    if (!theme) return null;
    const off = (folder: ThemeFolder) =>
      size < folder.min * folder.scale
        ? folder.min * folder.scale - size
        : size > folder.max * folder.scale
          ? // A picture made larger looks worse than one made smaller.
            (size - folder.max * folder.scale) * 4
          : 0;
    const folders = [...theme.folders].sort((a, b) => off(a) - off(b));
    for (const folder of folders)
      for (const root of [...extra, ...roots]) {
        const found = inFolder(join(root, themeName, folder.path), name);
        if (found) return found;
      }
    for (const parent of theme.inherits) {
      const found = inTheme(parent, name, size, extra, seen);
      if (found) return found;
    }
    return null;
  };
  return {
    /** The file of icon `name` for a picture `size` pixels wide; `folder` is
     *  one the program keeps icons of its own in. */
    find(name: string, size: number, folder = ""): string | null {
      // What another program names is looked at only where that is no wait.
      if (isAbsolute(name)) return isNear(name) && isPicture(name) ? name : null;
      if (!name || name.includes("/")) return null;
      const extra = isNear(folder) ? [folder] : [];
      const seen = new Set<string>();
      const themed =
        inTheme(options.theme, name, size, extra, seen) ??
        inTheme("hicolor", name, size, extra, seen);
      if (themed) return themed;
      for (const loose of [
        ...extra,
        ...roots,
        ...options.dataFolders.map((each) => join(each, "pixmaps")),
      ]) {
        const found = inFolder(loose, name);
        if (found) return found;
      }
      return null;
    },
  };
}
export type IconTheme = ReturnType<typeof createIconTheme>;
