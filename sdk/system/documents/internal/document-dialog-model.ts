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
 *  source, Existing (only when the host's file browser can be a tab), Recent. */
export function dialogTabs(
  shape: DocumentDialogShape,
  existing = true,
): { value: DocumentDialogTab; label: string }[] {
  return [
    ...(shape.canCreate === false ? [] : [{ value: "new", label: "New" }]),
    ...(shape.sources ?? []).map((source) => ({
      value: sourceTab(source.id),
      label: source.label,
    })),
    ...(existing ? [{ value: "existing", label: "Existing" }] : []),
    { value: "recent", label: "Recent" },
  ];
}

/**
 * How a document is chosen when the host's file panels stand alone (the
 * Mac's: they cannot be a tab of the dialog), as a Mac app chooses one:
 * - `panel`: straight to the host's Open panel. Open… does this, and so does
 *   New… in an app that creates nothing. The panel lists its own recents.
 * - `new`: the app's one kind of new document, made at once (⌘N).
 * - `dialog`: the dialog for what the panel cannot offer (several templates,
 *   the app's sources), without its Existing tab; its Open… button opens
 *   the panel.
 */
export function standaloneRoute(
  shape: DocumentDialogShape,
  want: "new" | "open",
): "panel" | "new" | "dialog" {
  if (shape.sources?.length) return "dialog";
  if (want === "open" || shape.canCreate === false) return "panel";
  return newTemplates(shape).length > 1 ? "dialog" : "new";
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
 *  else Recent when there are recents, else Existing. Without an Existing
 *  tab, the first source (else Recent). */
export function initialTab(
  shape: DocumentDialogShape,
  want: "new" | "open",
  recentCount: number,
  existing = true,
): DocumentDialogTab {
  if (want === "new" && shape.canCreate !== false) return "new";
  if (recentCount > 0) return "recent";
  if (existing) return "existing";
  const source = shape.sources?.[0];
  return source ? sourceTab(source.id) : "recent";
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
 *  else `fallback` (the app's start folder, or Documents). */
export function existingStartFolder(rows: readonly RecentRow[], fallback: string): string {
  return itemAt(rows, 0)?.folder ?? fallback;
}

/** An icon name from a DocumentCfg glyph class (`px-wrench` → `wrench`). */
export function iconName(glyph: string | undefined, fallback = "file"): string {
  return glyph ? glyph.replace(/^px-/, "") : fallback;
}
