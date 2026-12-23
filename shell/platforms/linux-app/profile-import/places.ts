// Where a file of the browser's Home has its place on this computer. There
// Home, the apps' data and the Trash were one tree of Yore's; here they are the
// user's own folders, some of which other programs read.

/** One item of the archive's tree. */
export interface ArchivedItem {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly type: string;
  readonly mime: string;
}

export interface RealPlaces {
  readonly home: string;
  /** The user's folders, by the name they have in the browser's Home. */
  readonly folders: Readonly<Record<string, string>>;
  readonly appData: (app: string) => string;
  /** For what has no place of its own, or a file of this computer has it. */
  readonly beside: string;
}

/** Why something stays in the archive. */
export type Unbrought =
  "trash" | "packages" | "machines" | "desktop" | "network" | "sync" | "browsing" | "links";

export type Place =
  | { readonly kind: "document"; readonly path: string }
  /** `rest`: the path in the app's folder. */
  | { readonly kind: "app"; readonly app: string; readonly rest: string; readonly path: string }
  | { readonly kind: "left"; readonly why: Unbrought };

/** Data folders that are no app's own documents: what they say is true of the
 *  other computer only, or can be had anew. */
const NOT_APPS: Readonly<Record<string, Unbrought>> = {
  packages: "packages",
  linux: "machines",
  Linux: "machines",
  "linux-debian": "machines",
  champagne: "machines",
  launcher: "desktop",
  startup: "desktop",
  sharing: "network",
  vnet: "network",
  appletalk: "network",
  // It has the name this device goes by among the user's others: two devices
  // of one name would take each other's changes for their own.
  sync: "sync",
  gecko: "browsing",
};

const EXTENSIONS: Readonly<Record<string, string>> = {
  "text/plain": ".txt",
  "text/markdown": ".md",
  "text/html": ".html",
  "application/json": ".json",
  "application/pdf": ".pdf",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/svg+xml": ".svg",
};

/** The most bytes a name has in Linux's filesystems, less a few for a number. */
const NAME_BYTES = 240;

/** A name a real folder can have: never a path, never none. */
export function realName(name: string, mime = ""): string {
  let clean = [...name]
    .map((char) => (char === "/" || char === "\0" ? "-" : char < " " || char === "\u007f" ? " " : char))
    .join("")
    .trim();
  if (clean === "" || clean === "." || clean === "..") clean = "Untitled";
  const dot = clean.lastIndexOf(".");
  let ending = dot > 0 ? clean.slice(dot) : (EXTENSIONS[mime.split(";")[0] ?? ""] ?? "");
  let stem = dot > 0 ? clean.slice(0, dot) : clean;
  if (Buffer.byteLength(ending) > 32) {
    stem += ending;
    ending = "";
  }
  while (Buffer.byteLength(stem + ending) > NAME_BYTES) stem = [...stem].slice(0, -1).join("");
  return stem + ending;
}

/** The names from Home down to `item`, or null when it hangs in the air. */
function trailOf(items: ReadonlyMap<string, ArchivedItem>, item: ArchivedItem): string[] | null {
  const names: string[] = [];
  const seen = new Set<string>();
  for (let at: ArchivedItem | undefined = item; at; at = items.get(at.parentId ?? "")) {
    if (at.parentId === null) return names.reverse();
    if (seen.has(at.id)) return null;
    seen.add(at.id);
    names.push(realName(at.name, at === item && at.type !== "folder" ? at.mime : ""));
  }
  return null;
}

export function placeOf(
  item: ArchivedItem,
  items: ReadonlyMap<string, ArchivedItem>,
  places: RealPlaces,
): Place {
  const trail = trailOf(items, item);
  if (!trail) return { kind: "left", why: "trash" };
  const [first = "", second, ...deep] = trail;
  if (first === "Trash") return { kind: "left", why: "trash" };
  if (item.type === "alias" || item.type === "shortcut") return { kind: "left", why: "links" };
  if (first === "Library") {
    if (second === undefined || deep.length === 0)
      // An app's own folder is made with what is in it; a file beside those is
      // nobody's.
      return item.type === "folder"
        ? { kind: "left", why: "desktop" }
        : { kind: "document", path: [places.beside, ...trail].join("/") };
    const why = NOT_APPS[second];
    if (why) return { kind: "left", why };
    // The apps the user made or installed: here each is a program, which is
    // installed by opening it.
    if (second === "apps")
      return item.type === "folder"
        ? { kind: "left", why: "desktop" }
        : { kind: "document", path: [places.beside, "Apps", ...deep.slice(-1)].join("/") };
    const rest = deep.join("/");
    return { kind: "app", app: second, rest, path: `${places.appData(second)}/${rest}` };
  }
  const folder = places.folders[first];
  if (folder)
    return second === undefined
      ? { kind: "left", why: "desktop" }
      : { kind: "document", path: [folder, second, ...deep].join("/") };
  // Hidden files of the home folder are other programs' settings, some of
  // which are run: an archive does not get to write one.
  if (first.startsWith("."))
    return { kind: "document", path: [places.beside, ...trail].join("/") };
  return { kind: "document", path: [places.home, ...trail].join("/") };
}

/** `value` with each path in the browser's Home that a string of it is made
 *  the one it has here. */
export function withRealPaths(value: string, places: RealPlaces): string {
  const real = (path: string): string => {
    if (path === "/Home") return places.home;
    if (!path.startsWith("/Home/")) return path;
    const [first = "", ...rest] = path.slice("/Home/".length).split("/");
    if (first === "Library" && rest[0]) return [places.appData(rest[0]), ...rest.slice(1)].join("/");
    return [places.folders[first] ?? `${places.home}/${first}`, ...rest].join("/");
  };
  const walk = (part: unknown): unknown => {
    if (typeof part === "string") return real(part);
    if (Array.isArray(part)) return part.map(walk);
    if (part && typeof part === "object")
      return Object.fromEntries(Object.entries(part).map(([key, each]) => [real(key), walk(each)]));
    return part;
  };
  if (!value.includes("/Home")) return value;
  try {
    return JSON.stringify(walk(JSON.parse(value)));
  } catch {
    // Not JSON: a path by itself, or none.
    return real(value);
  }
}
