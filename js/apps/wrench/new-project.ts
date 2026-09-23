// The New Project dialog's model — pure, bun-tested. What each tab can
// choose, and what the Recent tab lists. new-project-view.ts draws it;
// index.ts acts on the choice.

export type NewProjectTab = "new" | "examples" | "existing" | "recent";

export const NEW_PROJECT_TABS: readonly { value: NewProjectTab; label: string }[] = [
  { value: "new", label: "New" },
  { value: "examples", label: "Examples" },
  { value: "existing", label: "Existing" },
  { value: "recent", label: "Recent" },
];

/** What Open acts on: a template (a new draft), a sample (a new draft that
 *  starts as a copy of the shipped file), or a saved project (opened in
 *  place). */
export type NewProjectChoice =
  | { readonly kind: "template"; readonly id: string }
  | { readonly kind: "sample"; readonly file: string }
  | { readonly kind: "file"; readonly path: string };

/** How the dialog ended. `help` closes it too: at startup it is a screen
 *  modal, so a Help window opened behind it could not be used. */
export type NewProjectResult =
  | { readonly action: "open"; readonly choice: NewProjectChoice }
  | { readonly action: "cancel" }
  | { readonly action: "help" };

export interface RecentRow {
  readonly path: string;
  /** The file name without `.wrench`. */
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
      name: path.slice(slash + 1).replace(/\.wrench$/i, ""),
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
