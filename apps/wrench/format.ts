// Format commands — pure, bun-tested. One table drives the Format toolbar,
// the designer's right-click Format submenu, and the title palette's Format ▸
// command, so the three can never list different commands.
//
// Every command is a thin adapter over DesignSurface's pure geometry helpers
// (`sdk/gui/design-surface-geom.ts`): a selection becomes DesignItems, the
// helper answers new rects, and form-model's `applyRects` writes them back
// (rounded, clamped to the form and each type's minimum). Alignment and
// same-size use the FIRST control in the selection as the reference, so the
// caller passes the selection in the order the user picked it — VB6's rule
// (it anchors on the last-clicked control; ours is the first).

import {
  alignBottom,
  alignCenterH,
  alignCenterV,
  alignLeft,
  alignRight,
  alignToGrid,
  alignTop,
  centerInSurface,
  decreaseSpacingH,
  decreaseSpacingV,
  distributeH,
  distributeV,
  increaseSpacingH,
  increaseSpacingV,
  nudge,
  removeSpacingH,
  removeSpacingV,
  sameBoth,
  sameHeight,
  sameWidth,
  sizeToGrid,
  type DesignItem,
} from "../../sdk/gui/design-surface-geom.ts";
import { controlShape } from "../../sdk/wren/runtime/controls/registry.ts";
import {
  applyRects,
  frameSize,
  isLocked,
  parentMap,
  setFormProp,
  type WindowDoc,
} from "../../sdk/wren/runtime/form-model.ts";

export type FormatCommandId =
  | "align-left"
  | "align-center"
  | "align-right"
  | "align-top"
  | "align-middle"
  | "align-bottom"
  | "align-grid"
  | "same-width"
  | "same-height"
  | "same-both"
  | "size-grid"
  | "hspace-equal"
  | "hspace-increase"
  | "hspace-decrease"
  | "hspace-remove"
  | "vspace-equal"
  | "vspace-increase"
  | "vspace-decrease"
  | "vspace-remove"
  | "center-horizontal"
  | "center-vertical"
  | "lock";

export type FormatGroup = "align" | "size" | "hspace" | "vspace" | "center" | "lock";

export interface FormatCommand {
  readonly id: FormatCommandId;
  readonly group: FormatGroup;
  /** Menu row text. */
  readonly label: string;
  /** Toolbar tooltip — the menu label plus the group it belongs to. */
  readonly tooltip: string;
  readonly icon: string;
  /** Controls it needs selected before it can do anything (the lock needs none). */
  readonly minSelection: number;
}

/** Menu captions for each group (the Format submenu's submenus). */
export const FORMAT_GROUP_LABELS: Readonly<Record<FormatGroup, string>> = {
  align: "Align",
  size: "Make Same Size",
  hspace: "Horizontal Spacing",
  vspace: "Vertical Spacing",
  center: "Center in Window",
  lock: "Lock Controls",
};

function cmd(
  id: FormatCommandId,
  group: FormatGroup,
  label: string,
  tooltip: string,
  icon: string,
  minSelection: number,
): FormatCommand {
  return { id, group, label, tooltip, icon, minSelection };
}

export const FORMAT_COMMANDS: readonly FormatCommand[] = [
  cmd("align-left", "align", "Lefts", "Align Lefts", "align-left", 2),
  cmd("align-center", "align", "Centers", "Align Centers", "align-middle", 2),
  cmd("align-right", "align", "Rights", "Align Rights", "align-right", 2),
  cmd("align-top", "align", "Tops", "Align Tops", "align-top", 2),
  cmd("align-middle", "align", "Middles", "Align Middles", "align-middle-vert", 2),
  cmd("align-bottom", "align", "Bottoms", "Align Bottoms", "align-bottom", 2),
  cmd("align-grid", "align", "to Grid", "Align to Grid", "wrench-align-grid", 1),
  cmd("same-width", "size", "Width", "Make Same Width", "wrench-same-width", 2),
  cmd("same-height", "size", "Height", "Make Same Height", "wrench-same-height", 2),
  cmd("same-both", "size", "Both", "Make Same Size", "wrench-same-size", 2),
  cmd("size-grid", "size", "Size to Grid", "Size to Grid", "wrench-size-grid", 1),
  cmd(
    "hspace-equal",
    "hspace",
    "Make Equal",
    "Make Horizontal Spacing Equal",
    "wrench-hspace-equal",
    3,
  ),
  cmd(
    "hspace-increase",
    "hspace",
    "Increase",
    "Increase Horizontal Spacing",
    "wrench-hspace-increase",
    2,
  ),
  cmd(
    "hspace-decrease",
    "hspace",
    "Decrease",
    "Decrease Horizontal Spacing",
    "wrench-hspace-decrease",
    2,
  ),
  cmd("hspace-remove", "hspace", "Remove", "Remove Horizontal Spacing", "wrench-hspace-remove", 2),
  cmd(
    "vspace-equal",
    "vspace",
    "Make Equal",
    "Make Vertical Spacing Equal",
    "wrench-vspace-equal",
    3,
  ),
  cmd(
    "vspace-increase",
    "vspace",
    "Increase",
    "Increase Vertical Spacing",
    "wrench-vspace-increase",
    2,
  ),
  cmd(
    "vspace-decrease",
    "vspace",
    "Decrease",
    "Decrease Vertical Spacing",
    "wrench-vspace-decrease",
    2,
  ),
  cmd("vspace-remove", "vspace", "Remove", "Remove Vertical Spacing", "wrench-vspace-remove", 2),
  cmd(
    "center-horizontal",
    "center",
    "Horizontally",
    "Center Horizontally in Window",
    "wrench-center-h",
    1,
  ),
  cmd(
    "center-vertical",
    "center",
    "Vertically",
    "Center Vertically in Window",
    "wrench-center-v",
    1,
  ),
  cmd("lock", "lock", "Lock Controls", "Lock Controls", "lock", 0),
];

export function formatCommand(id: FormatCommandId): FormatCommand {
  const found = FORMAT_COMMANDS.find((c) => c.id === id);
  if (!found) throw new Error(`Unknown format command "${id}"`);
  return found;
}

/** The selection as DesignItems, in the order given (the reference first). */
function itemsFor(doc: WindowDoc, ids: readonly string[]): DesignItem[] {
  const out: DesignItem[] = [];
  for (const id of ids) {
    const c = doc.controls.find((control) => control.id === id);
    if (!c || out.some((item) => item.id === id)) continue;
    const min = controlShape(c.type).minSize;
    out.push({
      id: c.id,
      x: c.x,
      y: c.y,
      width: c.width,
      height: c.height,
      minWidth: min.width,
      minHeight: min.height,
      locked: isLocked(doc, c),
    });
  }
  return out;
}

/** The one container every selected control sits in (null = the form), or
 *  undefined when they are in different ones: aligning across two frames
 *  would compare coordinates in two different frames. */
function sharedParent(doc: WindowDoc, ids: readonly string[]): string | null | undefined {
  const parents = parentMap(doc.controls);
  const homes = new Set(ids.filter((id) => parents.has(id)).map((id) => parents.get(id) ?? null));
  return homes.size === 1 ? homes.values().next().value : homes.size === 0 ? null : undefined;
}

/** Whether the command can do anything for this selection (toolbar/menu
 *  enablement). A per-control lock does not count toward the minimum — the
 *  geometry helpers skip it, so counting it would enable a no-op. The form
 *  lock blocks every arrangement; the lock command itself always can. */
export function formatEnabled(
  doc: WindowDoc,
  ids: readonly string[],
  id: FormatCommandId,
): boolean {
  const command = formatCommand(id);
  if (command.group === "lock") return true;
  if (doc.form.locked) return false;
  if (sharedParent(doc, ids) === undefined) return false;
  const editable = itemsFor(doc, ids).filter((item) => item.locked !== true).length;
  return editable >= command.minSelection;
}

/** Runs one Format command over the selection (reference first). Returns the
 *  document unchanged when the command has nothing to do. */
export function applyFormat(
  doc: WindowDoc,
  ids: readonly string[],
  id: FormatCommandId,
  grid: number,
): WindowDoc {
  if (id === "lock") return setFormProp(doc, "locked", !doc.form.locked);
  if (!formatEnabled(doc, ids, id)) return doc;
  const items = itemsFor(doc, ids);
  const step = grid > 0 ? grid : 1;
  // Center in Form centres in the controls' container (VB6's frame).
  const frame = frameSize(doc, sharedParent(doc, ids) ?? null);
  const form = { x: 0, y: 0, width: frame.width, height: frame.height };
  const run = (): DesignItem[] => {
    switch (id) {
      case "align-left":
        return alignLeft(items);
      case "align-center":
        return alignCenterH(items);
      case "align-right":
        return alignRight(items);
      case "align-top":
        return alignTop(items);
      case "align-middle":
        return alignCenterV(items);
      case "align-bottom":
        return alignBottom(items);
      case "align-grid":
        return alignToGrid(items, step);
      case "same-width":
        return sameWidth(items);
      case "same-height":
        return sameHeight(items);
      case "same-both":
        return sameBoth(items);
      case "size-grid":
        return sizeToGrid(items, step);
      case "hspace-equal":
        return distributeH(items);
      case "hspace-increase":
        return increaseSpacingH(items, step);
      case "hspace-decrease":
        return decreaseSpacingH(items, step);
      case "hspace-remove":
        return removeSpacingH(items);
      case "vspace-equal":
        return distributeV(items);
      case "vspace-increase":
        return increaseSpacingV(items, step);
      case "vspace-decrease":
        return decreaseSpacingV(items, step);
      case "vspace-remove":
        return removeSpacingV(items);
      case "center-horizontal":
        return centerInSurface(items, form, "horizontal");
      case "center-vertical":
        return centerInSurface(items, form, "vertical");
    }
  };
  return applyRects(doc, run());
}

export interface NudgeKey {
  readonly dx: number;
  readonly dy: number;
  /** 1 px instead of a grid step. */
  readonly ctrl: boolean;
  /** Resize from the bottom-right corner instead of moving. */
  readonly shift: boolean;
}

/** Arrow-key nudge: moves by the grid step (Ctrl: 1 px) as one rigid group
 *  clamped to the form, or with Shift grows/shrinks each control. */
export function nudgeControls(
  doc: WindowDoc,
  ids: readonly string[],
  key: NudgeKey,
  grid: number,
): WindowDoc {
  const items = itemsFor(doc, ids);
  if (!items.length || doc.form.locked) return doc;
  // A rigid group moves inside its container; across containers each
  // control is still clamped to its own (applyRects).
  const frame = frameSize(doc, sharedParent(doc, ids) ?? null);
  const bounds = { x: 0, y: 0, width: frame.width, height: frame.height };
  const moved = nudge(items, key.dx, key.dy, {
    ctrl: key.ctrl,
    shift: key.shift,
    snap: grid,
    min: 1,
    bounds,
  });
  return applyRects(doc, moved);
}
