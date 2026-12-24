// Where a file of the browser's Home has its place on this computer. There
// Home, the apps' data and the Trash were one tree of Yore's; here they are the
// user's own folders, some of which other programs read.
//
// The rule for all of it: an archive brings the user's own content and taste.
// Whatever gives somebody rights, runs by itself, lowers a protection or speaks
// for another person does not come in unasked. An archive is a file, and a file
// may be anybody's: whoever sent it chose every name, date and word in it.
//
// So only what is known to be the user's own data goes where an app reads it,
// and all else is set aside, in a folder nothing starts anything from.

import { HOME as BROWSER_HOME } from "../../../../sdk/system/files/internal/vfs-folders.ts";

/** Why something is set aside: it may be a program, it would have its place if
 *  the archive were known to be the user's, or Sync brings it. */
export type SetAside = "program" | "unproven" | "synced";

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
  /** The user's folders, by the name they have in the browser's Home; null for
   *  one that has no place of its own here. */
  readonly folders: Readonly<Record<string, string | null>>;
  readonly appData: (app: string) => string;
  /** For what is set aside, and what there are two of. */
  readonly beside: string;
}

/** Why something stays in the archive. */
export type Unbrought =
  | "trash"
  | "packages"
  | "machines"
  | "desktop"
  | "network"
  | "sync"
  | "browsing"
  | "links";

export type Place =
  | { readonly kind: "document"; readonly path: string }
  /** `rest`: the path in the app's folder. */
  | { readonly kind: "app"; readonly app: string; readonly rest: string; readonly path: string }
  /** Set aside. `from`: the folder of the archive it was in; `apps`: it comes
   *  with what apps keep, not with the documents. */
  | {
      readonly kind: "aside";
      readonly from: string;
      readonly apps: boolean;
      readonly why: SetAside;
      readonly path: string;
    }
  | { readonly kind: "left"; readonly why: Unbrought };

/** Data folders that say what is true of the other computer only, or that can
 *  be had anew. */
const LEFT: ReadonlyMap<string, Unbrought> = new Map([
  ["packages", "packages"],
  ["linux", "machines"],
  ["Linux", "machines"],
  ["linux-debian", "machines"],
  ["champagne", "machines"],
  ["launcher", "desktop"],
  ["startup", "desktop"],
  ["sharing", "network"],
  ["vnet", "network"],
  ["appletalk", "network"],
  // It has the name this device goes by among the user's others: two devices
  // of one name would take each other's changes for their own.
  ["sync", "sync"],
  ["gecko", "browsing"],
]);

interface AppData {
  /** The folders of it that hold data only (absent: all of it does). */
  readonly folders?: readonly string[];
  /** It holds what others said, or says whom the user knows and listens to: it
   *  is put in place only from an archive that is proven to be the user's. */
  readonly ofPeople?: true;
}

/** The apps whose folders hold data. One that keeps scripts, programs or pages
 *  with programs in them (Buzz, Scribe, Slide, Wrench, the site's settings, the
 *  emulators) is not here, nor may one be added that starts any by itself. */
const DATA: ReadonlyMap<string, AppData> = new Map<string, AppData>([
  ["classicube", {}],
  ["doom", {}],
  ["stickies", {}],
  ["tasks", {}],
  ["brush", { folders: ["Drafts"] }],
  ["burst", { folders: ["Drafts"] }],
  ["groove", { folders: ["Drafts"] }],
  ["page", { folders: ["Drafts"] }],
  ["sheet", { folders: ["Drafts"] }],
  ["text", { folders: ["Drafts"] }],
  // The feeds followed, which it fetches.
  ["beacon", { ofPeople: true }],
  // Calendars shared with others and subscribed to, and their invitations.
  ["calendar", { ofPeople: true }],
  ["cards", { ofPeople: true }],
  ["chirp", { ofPeople: true }],
  // Not the Outbox: what is in it is sent.
  ["mail", { folders: ["Inbox", "Sent", "Drafts"], ofPeople: true }],
]);

/** Files that are programs, wherever they are. */
const PROGRAMS = /\.(?:wap|wrench|wren|droplet|desktop|appimage|sh|exe|com|bat|js|mjs|ts|py)$/i;
/** Files the desktop would take for a program of this computer. */
const STARTERS = /\.(?:desktop|appimage)$/i;

/** Folders of Home whose files run when somebody looks at them: a page of the
 *  site may have a program in it. */
const RUNS_PAGES = "Site";

/** Folders whose files go on to other people or computers. What a Sync folder
 *  holds comes by itself once it is joined here, and a file that differs would
 *  go to all who have it. */
export const SPREADS: Readonly<Record<string, SetAside>> = { Sync: "synced", Shared: "unproven" };

/** The most folders something is in. */
const DEEPEST = 64;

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
  let clean = Array.from(name)
    .map((char) =>
      char === "/" || char === "\0" ? "-" : char < " " || char === "\u007f" ? " " : char,
    )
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
  while (Buffer.byteLength(stem + ending) > NAME_BYTES)
    stem = Array.from(stem).slice(0, -1).join("");
  return stem + ending;
}

/** The names from Home down to `item`, or null when it hangs in the air. */
function trailOf(items: ReadonlyMap<string, ArchivedItem>, item: ArchivedItem): string[] | null {
  const names: string[] = [];
  const seen = new Set<string>();
  for (let at: ArchivedItem | undefined = item; at; at = items.get(at.parentId)) {
    if (at.parentId === null) return names.reverse();
    if (seen.has(at.id) || seen.size > DEEPEST) return null;
    seen.add(at.id);
    names.push(realName(at.name, at === item && at.type !== "folder" ? at.mime : ""));
  }
  return null;
}

/** The app whose data `item` is, or null. */
export function appOf(item: ArchivedItem, items: ReadonlyMap<string, ArchivedItem>): string | null {
  const [first, app, ...inApp] = trailOf(items, item) ?? [];
  return first === "Library" && app !== undefined && inApp.length > 0 ? app : null;
}

/** What is set aside of `trail`. */
const aside = (
  trail: readonly string[],
  places: RealPlaces,
  apps: boolean,
  why: SetAside = "program",
): Place => ({
  kind: "aside",
  why,
  from: trail.slice(0, -1).slice(0, 3).join("/") || "Home",
  apps,
  path: [places.beside, "Set Aside", ...trail].join("/"),
});

/** Whose the archive is: proven to be the user's, said by the user to be so
 *  (nobody signed it, and they opened its keys), or neither. Of one they say is
 *  theirs only letters, contacts, chats and their like come to their places: what
 *  would be given to others, or be read by other programs, waits for proof. */
export type Whose = "own" | "said" | "unproven";

/** Where `item` goes. */
export function placeOf(
  item: ArchivedItem,
  items: ReadonlyMap<string, ArchivedItem>,
  places: RealPlaces,
  whose: Whose,
): Place {
  const trail = trailOf(items, item);
  if (!trail) return { kind: "left", why: "trash" };
  const [first = "", ...inFirst] = trail;
  const isFolder = item.type === "folder";
  /** As it will be: what is taken out of a name must not make it a program. */
  const name = trail[trail.length - 1] ?? "";
  /** Something hidden is read by some program that was not told of it: a
   *  repository's hooks, an editor's tasks. */
  const isHidden = trail.some((each) => each.startsWith("."));
  if (first === "Trash") return { kind: "left", why: "trash" };
  if (item.type === "alias" || item.type === "shortcut") return { kind: "left", why: "links" };
  if (first === "Library") {
    const [app, ...inApp] = inFirst;
    // An app's folder is made with what is in it.
    if (isFolder) return { kind: "left", why: "desktop" };
    if (app === undefined || inApp.length === 0) return aside(trail, places, true);
    const why = LEFT.get(app);
    if (why) return { kind: "left", why };
    const data = DATA.get(app);
    if (
      !data ||
      isHidden ||
      (data.folders && !data.folders.includes(inApp[0] ?? "")) ||
      PROGRAMS.test(name)
    )
      return aside(trail, places, true);
    if (data.ofPeople && whose === "unproven") return aside(trail, places, true, "unproven");
    const rest = inApp.join("/");
    return { kind: "app", app, rest, path: `${places.appData(app)}/${rest}` };
  }
  const isNamed = Object.hasOwn(places.folders, first);
  // The user has such a folder, whatever it is called here.
  if (isFolder && isNamed && inFirst.length === 0) return { kind: "left", why: "desktop" };
  if (first === RUNS_PAGES || isHidden || STARTERS.test(name))
    return isFolder ? { kind: "left", why: "desktop" } : aside(trail, places, false);
  const spreads = Object.hasOwn(SPREADS, first) ? SPREADS[first] : undefined;
  const why = spreads ?? (isNamed || whose === "own" ? undefined : "unproven");
  if (why === "synced" || (why && whose !== "own"))
    return isFolder ? { kind: "left", why: "desktop" } : aside(trail, places, false, why);
  // Other programs read some names there that are not hidden: Node looks for
  // `node_modules` in every folder above a project.
  if (!isNamed) return { kind: "document", path: [places.home, ...trail].join("/") };
  const folder = places.folders[first];
  if (folder) return { kind: "document", path: [folder, ...inFirst].join("/") };
  return isFolder ? { kind: "left", why: "desktop" } : aside(trail, places, false);
}

/** `value` with each path in the browser's Home that a string of it is made
 *  the one it has here. */
export function withRealPaths(value: string, places: RealPlaces): string {
  const real = (path: string): string => {
    if (path === BROWSER_HOME) return places.home;
    if (!path.startsWith(`${BROWSER_HOME}/`)) return path;
    const [first = "", ...rest] = path.slice(BROWSER_HOME.length + 1).split("/");
    if (first === "Library" && rest[0] && DATA.has(rest[0]))
      return [places.appData(rest[0]), ...rest.slice(1)].join("/");
    return [places.folders[first] ?? `${places.home}/${first}`, ...rest].join("/");
  };
  const walk = (part: unknown): unknown => {
    if (typeof part === "string") return real(part);
    if (Array.isArray(part)) return part.map(walk);
    if (part && typeof part === "object")
      return Object.fromEntries(Object.entries(part).map(([key, each]) => [real(key), walk(each)]));
    return part;
  };
  if (!value.includes(BROWSER_HOME)) return value;
  try {
    return JSON.stringify(walk(JSON.parse(value)));
  } catch {
    // Not JSON: a path by itself, or none.
    return real(value);
  }
}
