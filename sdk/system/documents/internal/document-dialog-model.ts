import { itemAt } from "../../../std/array.ts";
// The document dialog's model — pure, bun-tested. Which tabs a document app's
// dialog has, which one it opens on, what New offers and what Recent lists.
// document-dialog.ts draws it; documents.ts acts on the choice.

import type { DocumentTemplate } from "../model.ts";

/** A tab's value: "new", "existing", "recent", or `source:<id>`. */
export type DocumentDialogTab = string;

/** The part of a DocumentCfg the dialog's shape depends on. */
export interface DocumentDialogShape {
  readonly appLabel: string;
  readonly canCreate?: boolean;
  readonly templates?: readonly DocumentTemplate[];
  readonly sources?: readonly { readonly id: string; readonly label: string }[];
}

export const sourceTab = (id: string): DocumentDialogTab => `source:${id}`;

/** The tabs, in order: New (only an app that creates documents), each
 *  source, Existing, Recent. */
export function dialogTabs(
  shape: DocumentDialogShape,
): { value: DocumentDialogTab; label: string }[] {
  return [
    ...(shape.canCreate === false ? [] : [{ value: "new", label: "New" }]),
    ...(shape.sources ?? []).map((source) => ({
      value: sourceTab(source.id),
      label: source.label,
    })),
    { value: "existing", label: "Existing" },
    { value: "recent", label: "Recent" },
  ];
}

/** What New offers: the app's templates, or one blank document. */
export function newTemplates(shape: DocumentDialogShape): readonly DocumentTemplate[] {
  if (shape.canCreate === false) return [];
  if (shape.templates?.length) return shape.templates;
  return [
    {
      id: "blank",
      title: `Blank ${shape.appLabel} Document`,
      description: `An empty ${shape.appLabel} document.`,
      icon: "file",
    },
  ];
}

/** The tab the dialog opens on: New when asked for (and there is one),
 *  else Recent when there are recents, else Existing. */
export function initialTab(
  shape: DocumentDialogShape,
  want: "new" | "open",
  recentCount: number,
): DocumentDialogTab {
  if (want === "new" && shape.canCreate !== false) return "new";
  return recentCount > 0 ? "recent" : "existing";
}

/** The dialog's title. */
export function dialogTitle(shape: DocumentDialogShape): string {
  return shape.canCreate === false ? `Open — ${shape.appLabel}` : `New or Open — ${shape.appLabel}`;
}

export interface RecentRow {
  readonly path: string;
  /** The file name. */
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
      name: path.slice(slash + 1),
      folder: slash > 0 ? path.slice(0, slash) : "/",
    });
  }
  return rows;
}

/** Where the Existing tab starts browsing: the folder of the newest recent,
 *  else the app's start folder, else Documents. */
export function existingStartFolder(rows: readonly RecentRow[], startFolder?: string): string {
  return itemAt(rows, 0)?.folder ?? startFolder ?? "/Home/Documents";
}

/** An icon name from a DocumentCfg glyph class (`px-wrench` → `wrench`). */
export function iconName(glyph: string | undefined, fallback = "file"): string {
  return glyph ? glyph.replace(/^px-/, "") : fallback;
}
