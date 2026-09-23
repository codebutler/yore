// Control registry — one module per control plus this index. Each entry is
// data plus one factory; nothing else in the app switches on control type.
// `build(mode)` returns the SAME toolkit widget in design and in run (WYSIWYG
// by construction): design mode places it under DesignSurface's capture
// layer, run mode (F4) places it in a plain window and wires events.

import { label } from "./label.ts";
import { textbox } from "./textbox.ts";
import { groupbox } from "./groupbox.ts";
import { button } from "./button.ts";
import { checkbox } from "./checkbox.ts";
import { radio } from "./radio.ts";
import { combobox } from "./combobox.ts";
import { listbox } from "./listbox.ts";
import { hslider } from "./hslider.ts";
import { vslider } from "./vslider.ts";
import { image } from "./image.ts";
import { progressbar } from "./progressbar.ts";
import { timer } from "./timer.ts";
import { commonDialog } from "./common-dialog.ts";
import { picturebox } from "./picturebox.ts";
import { shape, line } from "./shapes.ts";
import { dirlist, filelist } from "./filelists.ts";
import { column, row } from "./flowboxes.ts";
import type { ControlType } from "./types.ts";

export type {
  BuildContext,
  CallResult,
  ControlInstance,
  ControlMode,
  ControlType,
  EventSpec,
  MethodSpec,
  PropSpec,
  PropValue,
} from "./types.ts";
export { COMMON_PROPS, FONT_KEYS, VISUAL_METHODS, commonDefaults, dragEvents } from "./types.ts";

/** Toolbox order — VB6's, for the controls Wrench has. */
export const CONTROL_TYPES: readonly ControlType[] = [
  picturebox,
  label,
  textbox,
  groupbox,
  button,
  checkbox,
  radio,
  combobox,
  listbox,
  hslider,
  vslider,
  image,
  progressbar,
  timer,
  dirlist,
  filelist,
  shape,
  line,
  row,
  column,
  commonDialog,
];

export function controlType(type: string): ControlType {
  const found = CONTROL_TYPES.find((k) => k.type === type);
  if (!found) throw new Error(`Unknown control type "${type}"`);
  return found;
}
