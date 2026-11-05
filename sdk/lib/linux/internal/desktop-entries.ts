// desktop-entries.js — freedesktop .desktop parsing for the guest app launcher.
//
// The RUNNING guest's filesystem is mounted live at /Linux (reverse 9P over
// vsock — issue #472, sdk/lib/linux/internal/guest-fs.js + sdk/system/files/internal/backends/guest-9p.js), and
// the Linux tray menu's Applications submenu reads the guest system profile's
// share/applications/*.desktop off that mount on every open — a `nix-env -iA`
// install appears on the next menu open. This module turns the raw freedesktop
// text into launcher entries and groups them into classic GNOME/KDE-style menu
// categories (Games, Accessories, …) from each entry's Categories= field.
//
// Pure browser-free leaf module (bun-tested): text in, objects out. The VFS
// walk + menu live in the Linux app (apps/linux/index.js).

/**
 * Parse one .desktop file's text. Only the [Desktop Entry] group is read;
 * localized keys (Name[fr]=…) are ignored in favor of the plain key.
 * @param {string} text
 * @returns {{ type: string, name: string, comment: string, icon: string,
 *             exec: string, categories: string[], noDisplay: boolean, terminal: boolean }}
 */
export function parseDesktopEntry(text: string): {
  type: string;
  name: string;
  comment: string;
  icon: string;
  exec: string;
  categories: string[];
  noDisplay: boolean;
  terminal: boolean;
} {
  const out = {
    type: "",
    name: "",
    comment: "",
    icon: "",
    exec: "",
    /** @type {string[]} */
    categories: [] as string[],
    noDisplay: false,
    terminal: false,
  };
  let inEntry = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("[")) {
      inEntry = line === "[Desktop Entry]";
      continue;
    }
    if (!inEntry) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    switch (key) {
      case "Type":
        out.type = value;
        break;
      case "Name":
        out.name = value;
        break;
      case "Comment":
        out.comment = value;
        break;
      case "Icon":
        out.icon = value;
        break;
      case "Exec":
        out.exec = value;
        break;
      case "Categories":
        // Semicolon-separated, conventionally ;-terminated → drop empties.
        out.categories = value.split(";").filter(Boolean);
        break;
      case "NoDisplay":
        out.noDisplay = value === "true";
        break;
      case "Terminal":
        out.terminal = value === "true";
        break;
    }
  }
  return out;
}

/**
 * Turn an Exec= line into a plain shell command: strip the freedesktop field
 * codes (%f %F %u %U %i %c %k, and literal %%) a launcher without a file/URL
 * context must drop, then collapse whitespace.
 * @param {string} exec
 * @returns {string}
 */
export function execToCommand(exec: string): string {
  return exec
    .replace(/%%/g, "%")
    .replace(/ ?%[fFuUick]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// freedesktop "Main Categories" → classic GNOME/KDE menu folder, in the order
// a multi-category entry is claimed (Game;LogicGame;GTK → Games). Additional
// categories (LogicGame, GTK, GNOME…) never name a folder — only these do.
const MENU_FOLDERS: readonly (readonly [string, string])[] = [
  ["Game", "Games"],
  ["Utility", "Accessories"],
  ["Graphics", "Graphics"],
  ["AudioVideo", "Sound & Video"],
  ["Audio", "Sound & Video"],
  ["Video", "Sound & Video"],
  ["Network", "Internet"],
  ["Office", "Office"],
  ["Development", "Programming"],
  ["Education", "Education"],
  ["Science", "Science"],
  ["Settings", "Settings"],
  ["System", "System Tools"],
];
const OTHER_FOLDER = "Other";

/**
 * The launcher menu folder for one entry's Categories= list — first main
 * category present wins (spec order above, not the entry's order, so
 * "AudioVideo;Video" is stably "Sound & Video"). No main category → "Other".
 * @param {string[]} categories
 * @returns {string}
 */
export function menuCategoryFor(categories: string[]): string {
  const have = new Set(categories);
  for (const [cat, folder] of MENU_FOLDERS) {
    if (have.has(cat)) return folder;
  }
  return OTHER_FOLDER;
}

/**
 * Collect launchable applications from a set of .desktop files: keep
 * Type=Application entries with a Name and an Exec, drop NoDisplay and
 * Terminal entries (the launcher maps Wayland windows, not TUIs), sort by
 * name. Each entry carries its resolved menu `category`.
 * @param {{ file: string, text: string }[]} files
 * @returns {{ name: string, comment: string, icon: string, cmd: string, file: string, category: string }[]}
 */
export function collectApplications(
  files: { file: string; text: string }[],
): { name: string; comment: string; icon: string; cmd: string; file: string; category: string }[] {
  const apps = [];
  for (const { file, text } of files) {
    const e = parseDesktopEntry(text);
    if (e.type !== "Application" || e.noDisplay || e.terminal) continue;
    const cmd = execToCommand(e.exec);
    if (!e.name || !cmd) continue;
    apps.push({
      name: e.name,
      comment: e.comment,
      icon: e.icon,
      cmd,
      file,
      category: menuCategoryFor(e.categories),
    });
  }
  apps.sort((a, b) => a.name.localeCompare(b.name));
  return apps;
}

/**
 * Group collected applications into sorted menu folders:
 * [{ category, apps }] with categories in classic menu order (the MENU_FOLDERS
 * order above, "Other" last) and apps already name-sorted by collect.
 * @param {ReturnType<typeof collectApplications>} apps
 * @returns {{ category: string, apps: ReturnType<typeof collectApplications> }[]}
 */
export function groupApplications(
  apps: ReturnType<typeof collectApplications>,
): { category: string; apps: ReturnType<typeof collectApplications> }[] {
  const byCat: Map<string, ReturnType<typeof collectApplications>> = new Map();
  for (const a of apps) {
    let list = byCat.get(a.category);
    if (!list) byCat.set(a.category, (list = []));
    list.push(a);
  }
  const order = [...new Set(MENU_FOLDERS.map(([, f]) => f))];
  order.push(OTHER_FOLDER);
  const out = [];
  for (const category of order) {
    const list = byCat.get(category);
    if (list) out.push({ category, apps: list });
  }
  return out;
}
