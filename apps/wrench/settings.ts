// Wrench's Options — pure, bun-tested. IDE-wide (every Wrench window shares
// them), persisted by index.ts through the app-state storage seam. Only the
// options that work today exist: no dead checkboxes (the plan's rule), so the
// Editor page arrives with the Code tab (F4). Print Setup's page choices
// (F13) are stored here too: VB6's Print Setup was IDE-wide as well. So is
// whether a cold launch shows the New Project dialog.

import {
  DEFAULT_PAGE_SETUP,
  isMargin,
  isOrientation,
  type PageSetup,
} from "../../sdk/wren/runtime/print-model.ts";
import { propertyAt } from "../../sdk/std/record.ts";

export interface WrenchSettings {
  /** The designer grid step, px. */
  readonly gridSize: number;
  /** Draw the grid's dots on the form. */
  readonly showGrid: boolean;
  /** View ▸ Show Bindings (F16 § 8.1): draw every binding's cord, not only
   *  the selection's (Alt held shows them all for the moment). */
  readonly showBindings: boolean;
  /** Moves, resizes, placements and nudges land on the grid. */
  readonly snapToGrid: boolean;
  /** Print Setup: how Print…, PrintForm and the Printer lay out a page. */
  readonly page: PageSetup;
  /** A cold launch with no drafts to restore opens the New Project dialog;
   *  off, it opens a blank project straight away. */
  readonly showNewProjectDialog: boolean;
  /** Ctrl+S formats every open Code tab before it saves. Off by default. */
  readonly formatOnSave: boolean;
}

export const SETTINGS_KEY = "yore.wrench.options";
export const GRID_MIN = 2;
export const GRID_MAX = 50;

export const DEFAULT_SETTINGS: WrenchSettings = {
  gridSize: 10,
  showGrid: true,
  showBindings: false,
  snapToGrid: true,
  page: DEFAULT_PAGE_SETUP,
  showNewProjectDialog: true,
  formatOnSave: false,
};

/** Whatever was stored (or typed), as usable settings: unknown keys dropped,
 *  a grid step rounded and clamped to 2–50 px, missing values defaulted. */
export function normalizeSettings(raw: unknown): WrenchSettings {
  const record = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const size = Math.round(Number(record.gridSize));
  return {
    gridSize: Number.isFinite(size)
      ? Math.max(GRID_MIN, Math.min(GRID_MAX, size))
      : DEFAULT_SETTINGS.gridSize,
    showGrid: typeof record.showGrid === "boolean" ? record.showGrid : DEFAULT_SETTINGS.showGrid,
    showBindings:
      typeof record.showBindings === "boolean"
        ? record.showBindings
        : DEFAULT_SETTINGS.showBindings,
    snapToGrid:
      typeof record.snapToGrid === "boolean" ? record.snapToGrid : DEFAULT_SETTINGS.snapToGrid,
    page: normalizePageSetup(record.page),
    showNewProjectDialog:
      typeof record.showNewProjectDialog === "boolean"
        ? record.showNewProjectDialog
        : DEFAULT_SETTINGS.showNewProjectDialog,
    formatOnSave:
      typeof record.formatOnSave === "boolean"
        ? record.formatOnSave
        : DEFAULT_SETTINGS.formatOnSave,
  };
}

/** The step a gesture snaps to: the grid when snapping is on, else 1 px. */
export function snapStep(settings: WrenchSettings): number {
  return settings.snapToGrid ? settings.gridSize : 1;
}

/** A stored Print Setup, or the default for whatever is missing or unknown. */
export function normalizePageSetup(raw: unknown): PageSetup {
  const record = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  return {
    orientation: isOrientation(record.orientation)
      ? record.orientation
      : DEFAULT_PAGE_SETUP.orientation,
    margin: isMargin(record.margin) ? record.margin : DEFAULT_PAGE_SETUP.margin,
  };
}

/** Run tests on save is per project, kept apart from the IDE-wide options:
 *  a record of project inode → true, nothing for a project that has it off. */
export const TESTS_ON_SAVE_KEY = "yore.wrench.testsOnSave";

/** The stored record, or nothing on for anything that is not a record of booleans. */
export function parseTestsOnSave(raw: string | null): Readonly<Record<string, true>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw ?? "null");
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
  const out: Record<string, true> = {};
  for (const [inode, on] of Object.entries(parsed)) {
    if (on !== true && on !== false) return {};
    if (on) out[inode] = true;
  }
  return out;
}

/** Whether a project runs its tests on save (off unless set). */
export function testsOnSave(map: Readonly<Record<string, true>>, inode: string): boolean {
  return propertyAt(map, inode) === true;
}

/** The record with one project's choice changed (off drops the key). */
export function withTestsOnSave(
  map: Readonly<Record<string, true>>,
  inode: string,
  on: boolean,
): Readonly<Record<string, true>> {
  const { [inode]: _was, ...rest } = map;
  return on ? { ...rest, [inode]: true } : rest;
}
