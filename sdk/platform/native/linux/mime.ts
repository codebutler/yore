// The system's content types (the freedesktop.org Shared MIME-info database)
// and which program the user has each opened with (`mimeapps.list`).
import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface MimeDatabase {
  /** The type of a file by its name, or null when no name says. */
  typeOf(name: string): string | null;
  /** `type`, then each type it is a kind of, nearest first. */
  lineage(type: string): string[];
}

const read = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

/** Reads the `mime` folder of each data folder, most important first. */
export function readMimeDatabase(
  dataFolders: readonly string[],
  file: (path: string) => string = read,
): MimeDatabase {
  const names = new Map<string, string>();
  const endings = new Map<string, string>();
  const parents = new Map<string, string[]>();
  const aliases = new Map<string, string>();
  for (const folder of dataFolders) {
    const globs: { weight: number; type: string; glob: string }[] = [];
    for (const line of file(join(folder, "mime/globs2")).split("\n")) {
      const [weight, type, glob] = line.split(":");
      if (!line.startsWith("#") && type && glob) globs.push({ weight: Number(weight), type, glob });
    }
    globs.sort((a, b) => b.weight - a.weight);
    for (const { type, glob } of globs) {
      const lower = glob.toLowerCase();
      // Other patterns (`*.[0-9]`, `readme*`) are too few to be worth it.
      const [table, key] = /^\*[^*?[\]]+$/.test(lower) ? [endings, lower.slice(1)] : [names, lower];
      if (!/[*?[\]]/.test(key) && !table.has(key)) table.set(key, type);
    }
    for (const line of file(join(folder, "mime/subclasses")).split("\n")) {
      const [type, parent] = line.split(" ");
      if (type && parent) parents.set(type, [...(parents.get(type) ?? []), parent]);
    }
    for (const line of file(join(folder, "mime/aliases")).split("\n")) {
      const [alias, type] = line.split(" ");
      if (alias && type && !aliases.has(alias)) aliases.set(alias, type);
    }
  }
  return {
    typeOf(name) {
      const lower = name.toLowerCase();
      const whole = names.get(lower);
      if (whole) return whole;
      // The longest ending decides: `.tar.gz` before `.gz`.
      for (let at = 0; at < lower.length; at++) {
        const type = endings.get(lower.slice(at));
        if (type) return type;
      }
      return null;
    },
    lineage(type) {
      const found: string[] = [];
      let level = [aliases.get(type) ?? type];
      while (level.length) {
        const next: string[] = [];
        for (const each of level) {
          if (found.includes(each)) continue;
          found.push(each);
          next.push(...(parents.get(each) ?? []));
        }
        level = next;
      }
      // The specification's own two rules.
      if (type.startsWith("text/") && !found.includes("text/plain")) found.push("text/plain");
      return found;
    },
  };
}

export interface MimeApps {
  /** Desktop file ids (without `.desktop`), the most wanted first. */
  readonly defaults: ReadonlyMap<string, readonly string[]>;
  readonly added: ReadonlyMap<string, readonly string[]>;
  readonly removed: ReadonlyMap<string, readonly string[]>;
}

/** Reads the `mimeapps.list` files, most important first: those of the
 *  session `desktop` (`yore-mimeapps.list`) before the ones for all. */
export function readMimeApps(
  options: {
    readonly desktop: string;
    /** `$XDG_CONFIG_HOME`, then `$XDG_CONFIG_DIRS`. */
    readonly configFolders: readonly string[];
    readonly dataFolders: readonly string[];
  },
  file: (path: string) => string = read,
): MimeApps {
  const tables = {
    "Default Applications": new Map<string, string[]>(),
    "Added Associations": new Map<string, string[]>(),
    "Removed Associations": new Map<string, string[]>(),
  };
  const folders = [
    ...options.configFolders,
    ...options.dataFolders.map((folder) => join(folder, "applications")),
  ];
  for (const folder of folders)
    for (const name of [`${options.desktop}-mimeapps.list`, "mimeapps.list"]) {
      let table: Map<string, string[]> | null = null;
      for (const line of file(join(folder, name)).split("\n")) {
        const header = /^\[(.+)\]\s*$/.exec(line)?.[1];
        if (header) {
          table = header in tables ? tables[header as keyof typeof tables] : null;
          continue;
        }
        const at = line.indexOf("=");
        if (!table || at < 1) continue;
        const type = line.slice(0, at).trim();
        const ids = line
          .slice(at + 1)
          .split(";")
          .map((id) => id.trim().replace(/\.desktop$/, ""))
          .filter(Boolean);
        table.set(type, [...(table.get(type) ?? []), ...ids]);
      }
    }
  return {
    defaults: tables["Default Applications"],
    added: tables["Added Associations"],
    removed: tables["Removed Associations"],
  };
}

/** The programs that open `types` (a file's lineage), the best first. `claims`
 *  is every program's id with the types its desktop file names, those to
 *  prefer first. */
export function openersOf(
  types: readonly string[],
  apps: MimeApps,
  claims: readonly { readonly id: string; readonly types: readonly string[] }[],
): string[] {
  const installed = new Set(claims.map(({ id }) => id));
  const found = new Set<string>();
  for (const type of types) {
    const removed = new Set(apps.removed.get(type));
    for (const id of [
      ...(apps.defaults.get(type) ?? []),
      ...(apps.added.get(type) ?? []),
      ...claims.filter((each) => each.types.includes(type)).map(({ id: each }) => each),
    ])
      if (installed.has(id) && !removed.has(id)) found.add(id);
  }
  return [...found];
}
