// Control registry — every control the Toolbox offers, as a generic control
// type over a toolkit widget's generated designer metadata
// (widget-control.ts). Nothing else in the app switches on control type.
// `build(mode)` returns the SAME toolkit widget in design and in run (WYSIWYG
// by construction): design mode places it under DesignSurface's capture
// layer, run mode places it in a plain window and wires events.

import { DESIGNER_CONTROLS } from "../../generated/designer/index.ts";
import { Menu } from "../../generated/gui/toolkit/Menu.ts";
import type { ControlType } from "./types.ts";
import { widgetControlType } from "./widget-control.ts";

export type {
  AnyControlInstance,
  BuildContext,
  ControlMode,
  ControlType,
  EventSpec,
  PropSpec,
  PropValue,
} from "./types.ts";

/** What a menu item is (a form's menus are toolkit Menus): its hover text. */
export const MENU_DESCRIPTION = Menu.description;

/** Toolbox order: pictures and text first, then the buttons, the lists, the
 *  ranges, the files, the shapes and the layout boxes. */
const TOOLBOX_ORDER = [
  "PictureBox",
  "Canvas",
  "Label",
  "Input",
  "TextArea",
  "GroupBox",
  "Button",
  "Checkbox",
  "Radio",
  "ComboBox",
  "ListBox",
  "Slider",
  "Image",
  "Progress",
  "FolderList",
  "FileList",
  "Shape",
  "Line",
  "Row",
  "Column",
];

export const CONTROL_TYPES: readonly ControlType[] = TOOLBOX_ORDER.map((name) => {
  const design = DESIGNER_CONTROLS.find((c) => c.widget === name);
  if (!design) throw new Error(`Wrench: ${name} has no designer metadata (@wren-control).`);
  return widgetControlType(design);
});

export function controlType(type: string): ControlType {
  const found = CONTROL_TYPES.find((k) => k.type === type);
  if (!found) throw new Error(`Unknown control type "${type}"`);
  return found;
}
