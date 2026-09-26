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

/** Toolbox order for the classic controls: pictures and text first, then
 *  the buttons, the lists, the ranges, the files, the shapes and the layout
 *  boxes. */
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

/** Every public widget is a control (G1.5): the ones TOOLBOX_ORDER places
 *  first, then every other one the generator made, by Toolbox group and
 *  name — so a new SDK widget reaches the Toolbox with no step here. */
export const CONTROL_TYPES: readonly ControlType[] = [
  ...TOOLBOX_ORDER.map((name) => {
    const design = DESIGNER_CONTROLS.find((c) => c.widget === name);
    if (!design) throw new Error(`Wrench: ${name} has no designer metadata (@wren-control).`);
    return design;
  }),
  ...DESIGNER_CONTROLS.filter((c) => !TOOLBOX_ORDER.includes(c.widget)).sort(
    (a, b) => a.category.localeCompare(b.category) || a.widget.localeCompare(b.widget),
  ),
].map(widgetControlType);

export function controlType(type: string): ControlType {
  const found = CONTROL_TYPES.find((k) => k.type === type);
  if (!found) throw new Error(`Unknown control type "${type}"`);
  return found;
}
