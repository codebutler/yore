// The New Project dialog's model — pure, bun-tested. What each tab can
// choose, and what the Recent tab lists. new-project-view.ts draws it;
// index.ts acts on the choice.

export type NewProjectTab = "new" | "installed" | "existing" | "recent";

export const NEW_PROJECT_TABS: readonly { value: NewProjectTab; label: string }[] = [
  { value: "new", label: "New" },
  { value: "installed", label: "Installed Apps" },
  { value: "existing", label: "Existing" },
  { value: "recent", label: "Recent" },
];

/** What Open acts on: a template (new draft) or a saved project (in place). */
export type NewProjectChoice =
  | { readonly kind: "template"; readonly id: string }
  | { readonly kind: "file"; readonly path: string };

export interface InstalledProject {
  readonly path: string;
  readonly title: string;
  readonly description: string;
  readonly icon: string;
  readonly folder: string;
}

/** How the dialog ended. `help` closes it too: at startup it is a screen
 *  modal, so a Help window opened behind it could not be used. */
export type NewProjectResult =
  | { readonly action: "open"; readonly choice: NewProjectChoice }
  | { readonly action: "cancel" }
  | { readonly action: "help" };

export interface RecentRow {
  readonly path: string;
  /** The file name without `.wrench` or `.wrap`. */
  readonly name: string;
  /** The folder it is in. */
  readonly folder: string;
}

/** The Recent tab's rows: stored recents, newest first, strings only and
 *  each path once. */
export function recentRows(stored: unknown): RecentRow[] {
  if (!Array.isArray(stored)) return [];
  const seen = new Set<string>();
  const rows: RecentRow[] = [];
  for (const path of stored) {
    if (typeof path !== "string" || !path.startsWith("/") || seen.has(path)) continue;
    seen.add(path);
    const slash = path.lastIndexOf("/");
    rows.push({
      path,
      name: path.slice(slash + 1).replace(/\.(wrench|wrap)$/i, ""),
      folder: slash > 0 ? path.slice(0, slash) : "/",
    });
  }
  return rows;
}

/** Where the Existing tab starts browsing: the folder of the newest recent,
 *  else Documents. */
export function existingStartFolder(rows: readonly RecentRow[]): string {
  return rows[0]?.folder ?? "/Home/Documents";
}

/** The folder above `path` (the Existing tab's Up), or null at the top. */
export function parentFolder(path: string): string | null {
  if (path === "/" || !path.startsWith("/")) return null;
  const slash = path.replace(/\/+$/, "").lastIndexOf("/");
  return slash <= 0 ? "/" : path.slice(0, slash);
}

/** A folder entry the Existing tab shows: what a VFS listing gives, as far
 *  as the tab reads it. */
export interface ExistingEntry {
  readonly path: string;
  readonly name: string;
  readonly type: string;
  readonly label?: string;
}

/** One tile of the Existing tab: folders open, projects are picked, and
 *  every other file shows dimmed. */
export interface ExistingTile<E extends ExistingEntry = ExistingEntry> {
  readonly entry: E;
  readonly title: string;
  readonly selectable: boolean;
  readonly dimmed: boolean;
}

/** The Existing tab's tiles for a folder listing: folders first, then by
 *  name. */
export function existingTiles<E extends ExistingEntry>(entries: readonly E[]): ExistingTile<E>[] {
  return entries
    .map((entry) => ({
      entry,
      title: entry.label || entry.name,
      selectable: entry.type === "wrench" || entry.type === "wrap",
      dimmed: entry.type !== "folder" && entry.type !== "wrench" && entry.type !== "wrap",
    }))
    .sort((a, b) => {
      const af = a.entry.type === "folder";
      const bf = b.entry.type === "folder";
      if (af !== bf) return af ? -1 : 1;
      return a.title.localeCompare(b.title);
    });
}
