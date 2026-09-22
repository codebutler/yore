// Control registry — one module per control plus this index. Each entry is
// data plus one factory; nothing else in the app switches on control type.
// `build(mode)` returns the SAME toolkit widget in design and in run (WYSIWYG
// by construction): design mode places it under DesignSurface's capture
// layer, run mode (F4) places it in a plain window and wires events.

import { label } from "./label.ts";
import { commandButton } from "./command-button.ts";
import type { ControlType } from "./types.ts";

export type {
  ControlInstance,
  ControlMode,
  ControlType,
  EventSpec,
  PropCategory,
  PropSpec,
  PropValue,
} from "./types.ts";
export { COMMON_PROPS, commonDefaults } from "./types.ts";

/** Toolbox order (VB6's: Label before CommandButton). */
export const CONTROL_TYPES: readonly ControlType[] = [label, commandButton];

export function controlType(type: string): ControlType {
  const found = CONTROL_TYPES.find((k) => k.type === type);
  if (!found) throw new Error(`Unknown control type "${type}"`);
  return found;
}
