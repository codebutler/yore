// `.desktop` files (the freedesktop.org Desktop Entry specification): read for
// the Start menu, Open With and window icons, written for Yore's own apps.

/** An application as its `.desktop` file describes it. */
export interface DesktopEntry {
  /** The file itself. */
  readonly file?: string;
  /** The desktop file id: its path under `applications/`, `/` as `-`, with
   *  no `.desktop`. */
  readonly id: string;
  readonly name: string;
  readonly genericName?: string;
  readonly comment?: string;
  /** An icon name to find in the theme, or an absolute path. */
  readonly icon?: string;
  /** The command line, its field codes included. */
  readonly exec: string;
  readonly tryExec?: string;
  /** The folder it is started in. */
  readonly path?: string;
  readonly terminal: boolean;
  readonly noDisplay: boolean;
  readonly categories: readonly string[];
  readonly keywords: readonly string[];
  readonly mimeTypes: readonly string[];
  readonly startupWmClass?: string;
  readonly onlyShowIn: readonly string[];
  readonly notShowIn: readonly string[];
  /** What a session calls itself (`XDG_CURRENT_DESKTOP`). */
  readonly desktopNames?: readonly string[];
  /** Keys of the entry group the specification leaves to others (`X-…`). */
  readonly extra: Readonly<Record<string, string>>;
}

const HEADER = "[Desktop Entry]";

/** A string value's escapes: `\s`, `\n`, `\t`, `\r`, `\\`. */
function unescape(value: string): string {
  return value.replace(/\\(.)/g, (whole, char: string) => {
    switch (char) {
      case "s":
        return " ";
      case "n":
        return "\n";
      case "t":
        return "\t";
      case "r":
        return "\r";
      case "\\":
        return "\\";
      default:
        // Left for a list's own `\;`.
        return whole;
    }
  });
}

const escape = (value: string) =>
  value.replaceAll("\\", "\\\\").replaceAll("\n", "\\n").replaceAll("\t", "\\t");

function list(value: string | undefined): string[] {
  if (value === undefined) return [];
  return value
    .split(/(?<!\\);/)
    .map((item) => unescape(item.replaceAll("\\;", ";")).trim())
    .filter(Boolean);
}

/** The locale's keys in the order the specification looks them up:
 *  `lang_COUNTRY@MODIFIER`, `lang_COUNTRY`, `lang@MODIFIER`, `lang`. */
export function localeKeys(locale: string): string[] {
  const match = /^([a-z]{2,3})(?:_([A-Z]{2}))?(?:\.[^@]*)?(?:@(\w+))?$/.exec(locale);
  if (!match?.[1]) return [];
  const [, lang, country, modifier] = match;
  return [
    ...(country && modifier ? [`${lang}_${country}@${modifier}`] : []),
    ...(country ? [`${lang}_${country}`] : []),
    ...(modifier ? [`${lang}@${modifier}`] : []),
    lang,
  ];
}

/** The keys of a file's entry, and how a text one is read in `locale`. */
function readEntry(text: string, locale: string) {
  const keys = new Map<string, string>();
  let inside = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("[")) {
      // Only the first group is the entry; actions follow it.
      if (inside) break;
      inside = line === HEADER;
      continue;
    }
    const at = line.indexOf("=");
    if (!inside || at < 0) continue;
    const key = line.slice(0, at).trim();
    if (!keys.has(key)) keys.set(key, line.slice(at + 1).trim());
  }
  const locales = localeKeys(locale);
  const string = (key: string): string | undefined => {
    const value =
      locales.map((each) => keys.get(`${key}[${each}]`)).find((each) => each !== undefined) ??
      keys.get(key);
    return value === undefined || value === "" ? undefined : unescape(value);
  };
  return { keys, string };
}

/** A web address kept in a file (an entry of type Link). */
export interface DesktopLink {
  readonly name: string;
  readonly url: string;
  /** Yore's own icon for it. */
  readonly icon?: string;
}

/** The address `text` keeps, or null: a file from anywhere may name anything,
 *  so one that leads to a file of this computer is none. */
export function parseDesktopLink(text: string, locale = ""): DesktopLink | null {
  const { keys, string } = readEntry(text, locale);
  const name = string("Name");
  const url = keys.get("URL");
  if (keys.get("Type") !== "Link" || keys.get("Hidden") === "true" || !name || !url) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url) || /^file:/i.test(url)) return null;
  const icon = keys.get("X-Yore-Icon");
  return { name, url, ...(icon ? { icon } : {}) };
}

/** Writes the file of a web address. */
export function desktopLinkText({ name, url, icon }: DesktopLink): string {
  return [
    HEADER,
    "Type=Link",
    "Version=1.5",
    `Name=${escape(name)}`,
    `URL=${url}`,
    "Icon=text-html",
    ...(icon ? [`X-Yore-Icon=${icon}`] : []),
    "",
  ].join("\n");
}

/** The application `text` describes, or null when it is none to run: not an
 *  application, hidden (deleted), or without a name or a command. */
export function parseDesktopEntry(id: string, text: string, locale = ""): DesktopEntry | null {
  const { keys, string: text1 } = readEntry(text, locale);
  const flag = (key: string) => keys.get(key) === "true";
  const name = text1("Name");
  const exec = keys.get("Exec");
  if (keys.get("Type") !== "Application" || flag("Hidden") || !name || !exec) return null;
  const optional = {
    genericName: text1("GenericName"),
    comment: text1("Comment"),
    icon: text1("Icon"),
    tryExec: text1("TryExec"),
    path: text1("Path"),
    startupWmClass: text1("StartupWMClass"),
  };
  return {
    id,
    name,
    exec: unescape(exec),
    ...Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined)),
    terminal: flag("Terminal"),
    noDisplay: flag("NoDisplay"),
    categories: list(keys.get("Categories")),
    keywords: list(keys.get("Keywords")),
    mimeTypes: list(keys.get("MimeType")),
    onlyShowIn: list(keys.get("OnlyShowIn")),
    notShowIn: list(keys.get("NotShowIn")),
    ...(keys.has("DesktopNames") ? { desktopNames: list(keys.get("DesktopNames")) } : {}),
    extra: Object.fromEntries(
      [...keys]
        .filter(([key]) => key.startsWith("X-"))
        .map(([key, value]) => [key, unescape(value)]),
    ),
  };
}

/** Whether the entry is one for the menus of `desktop`
 *  (`$XDG_CURRENT_DESKTOP`'s names). */
export function shownIn(entry: DesktopEntry, desktop: readonly string[]): boolean {
  if (entry.noDisplay) return false;
  if (entry.notShowIn.some((each) => desktop.includes(each))) return false;
  return !entry.onlyShowIn.length || entry.onlyShowIn.some((each) => desktop.includes(each));
}

/** What an entry is started with. */
export interface LaunchTarget {
  /** Absolute paths. */
  readonly files?: readonly string[];
  readonly urls?: readonly string[];
}

/** Splits `Exec` into its arguments, quotes and escapes resolved. Null when a
 *  quote never closes. */
function execArguments(exec: string): string[] | null {
  const args: string[] = [];
  let current: string | null = null;
  for (let i = 0; i < exec.length; i++) {
    const char = exec[i] ?? "";
    if (char === '"') {
      current ??= "";
      for (i++; exec[i] !== '"'; i++) {
        if (i >= exec.length) return null;
        if (exec[i] === "\\" && /["`$\\]/.test(exec[i + 1] ?? "")) i++;
        current += exec[i] ?? "";
      }
    } else if (char === " " || char === "\t") {
      if (current !== null) args.push(current);
      current = null;
    } else current = (current ?? "") + char;
  }
  if (current !== null) args.push(current);
  return args;
}

/**
 * The commands that start `entry` with `target`, each an argument list (never
 * a shell's line): one, or one per item for an entry that takes a single file
 * or URL (`%f`, `%u`) and is given several.
 */
export function launchCommands(entry: DesktopEntry, target: LaunchTarget = {}): string[][] {
  const args = execArguments(entry.exec);
  if (!args?.length) return [];
  const files = target.files ?? [];
  const fileUrl = (path: string) => `file://${path.split("/").map(encodeURIComponent).join("/")}`;
  const urls = [...files.map(fileUrl), ...(target.urls ?? [])];
  // A web address is given to a program that takes only files as it is: the
  // specification allows it, and such a program says what it cannot open.
  const locals = [...files, ...(target.urls ?? [])];
  const expand = (file: string | null, url: string | null): string[] =>
    args.flatMap((arg) => {
      switch (arg) {
        case "%f":
          return file === null ? [] : [file];
        case "%F":
          return locals;
        case "%u":
          return url === null ? [] : [url];
        case "%U":
          return urls;
        case "%i":
          return entry.icon ? ["--icon", entry.icon] : [];
      }
      return [
        arg.replace(/%(.)/g, (_, code: string) => {
          if (code === "%") return "%";
          if (code === "c") return entry.name;
          if (code === "f") return file ?? "";
          if (code === "u") return url ?? "";
          return "";
        }),
      ];
    });
  const single = args.some((arg) => /%[fu]/.test(arg.replaceAll("%%", "")));
  if (single && locals.length > 1) return locals.map((file, i) => expand(file, urls[i] ?? null));
  return [expand(locals[0] ?? null, urls[0] ?? null)];
}

/** Writes an entry's file. */
export function desktopEntryText(entry: {
  readonly name: string;
  readonly exec: readonly string[];
  readonly comment?: string;
  readonly icon?: string;
  readonly noDisplay?: boolean;
  readonly categories?: readonly string[];
  readonly keywords?: readonly string[];
  readonly mimeTypes?: readonly string[];
  readonly startupWmClass?: string;
  readonly extra?: Readonly<Record<string, string>>;
}): string {
  const string = escape;
  const items = (values: readonly string[]) =>
    values.map((value) => `${string(value).replaceAll(";", "\\;")};`).join("");
  const quoted = (arg: string) =>
    /^%[a-zA-Z]$/.test(arg)
      ? arg
      : /^[\w@+=:,./-]+$/.test(arg)
        ? arg
        : `"${arg.replace(/(["`$\\])/g, "\\$1").replaceAll("%", "%%")}"`;
  const lines: Array<[string, string | undefined]> = [
    ["Type", "Application"],
    ["Version", "1.5"],
    ["Name", string(entry.name)],
    ["Comment", entry.comment && string(entry.comment)],
    ["Exec", string(entry.exec.map(quoted).join(" "))],
    ["Icon", entry.icon && string(entry.icon)],
    ["Terminal", "false"],
    ["NoDisplay", entry.noDisplay ? "true" : undefined],
    ["Categories", entry.categories?.length ? items(entry.categories) : undefined],
    ["Keywords", entry.keywords?.length ? items(entry.keywords) : undefined],
    ["MimeType", entry.mimeTypes?.length ? items(entry.mimeTypes) : undefined],
    ["StartupWMClass", entry.startupWmClass],
    ...Object.entries(entry.extra ?? {}).map(([key, value]): [string, string] => [
      key,
      string(value),
    ]),
  ];
  return `${HEADER}\n${lines
    .filter(([, value]) => value !== undefined && value !== "")
    .map(([key, value]) => `${key}=${value ?? ""}`)
    .join("\n")}\n`;
}

/** The registered categories (the menu specification's) of a Start menu
 *  category. */
const CATEGORIES: Readonly<Record<string, readonly string[]>> = {
  accessories: ["Utility"],
  internet: ["Network"],
  media: ["AudioVideo"],
  studio: ["Graphics"],
  personal: ["Office"],
  reference: ["Education"],
  legacy: ["System", "Emulator"],
  system: ["System"],
  service: ["System"],
  setting: ["Settings"],
  desk: ["Office"],
  game: ["Game"],
};

export function menuCategories(category: string): readonly string[] {
  return CATEGORIES[category] ?? ["Utility"];
}
