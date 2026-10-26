// Wrench state looks — the vocabulary (pure, bun-tested, no DOM/VFS at load).
//
// A control may carry a look for each of four interaction states (Hover,
// Pressed, Selected, Focused): a few paint fields that apply while the
// control is in that state. They are stored in the project file, per
// control, as `states:` (form-model.ts), shown in Properties as one section
// per state, and applied at run time as the widget's own state styles.
//
// A field's value is a scalar, like any stored prop: a colour is its Color
// text (`accent@0.28`, or `#336699/#88aadd` in memory and a { light, dark }
// pair in the file), an opacity a number, the rest a name or a boolean.
// This module only says WHICH states and fields exist and what each takes;
// reading and writing them is the form model's, and lowering them to paint is
// the run-time's.

import type { PaintState } from "../../platform/renderer/types.ts";
import type { PropValue } from "./form-model.ts";

/** The states a control can be given a look for, in file and Properties order. */
export const STATE_NAMES = ["hover", "pressed", "selected", "focus"] as const;
export type StateName = (typeof STATE_NAMES)[number];

export const STATE_LABELS: Readonly<Record<StateName, string>> = {
  hover: "Hover",
  pressed: "Pressed",
  selected: "Selected",
  focus: "Focused",
};

export function isStateName(value: string): value is StateName {
  return (STATE_NAMES as readonly string[]).includes(value);
}

/** The named cursors (every string member of the paint cursor union). */
type CursorName = Extract<NonNullable<PaintState["cursor"]>, string>;
export const CURSOR_NAMES = [
  "default",
  "pointer",
  "text",
  "grab",
  "grabbing",
  "move",
  "cell",
  "copy",
  "crosshair",
  "not-allowed",
  "none",
  "zoom-in",
  "col-resize",
  "row-resize",
  "ew-resize",
  "ns-resize",
  "nesw-resize",
  "nwse-resize",
] as const satisfies readonly CursorName[];
// Fails to compile when the paint union gains a cursor this list lacks.
const _everyCursorListed: CursorName extends (typeof CURSOR_NAMES)[number] ? true : never = true;
void _everyCursorListed;

export const WEIGHT_NAMES = ["normal", "medium", "bold"] as const;

export type StateFieldKind = "color" | "number" | "enum" | "boolean";

export interface StateField {
  readonly key: string;
  readonly label: string;
  readonly kind: StateFieldKind;
  /** The values an `enum` field takes. */
  readonly options?: readonly string[];
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
}

/** The paint fields a state look may set, in Properties order. */
export const STATE_FIELDS: readonly StateField[] = [
  { key: "background", label: "Background", kind: "color" },
  { key: "foreground", label: "Foreground", kind: "color" },
  { key: "border", label: "Border", kind: "color" },
  { key: "opacity", label: "Opacity", kind: "number", min: 0, max: 1, step: 0.05 },
  { key: "weight", label: "Weight", kind: "enum", options: WEIGHT_NAMES },
  { key: "underline", label: "Underline", kind: "boolean" },
  { key: "shadow", label: "Shadow", kind: "color" },
  { key: "cursor", label: "Cursor", kind: "enum", options: CURSOR_NAMES },
];

const FIELDS_BY_KEY: ReadonlyMap<string, StateField> = new Map(STATE_FIELDS.map((f) => [f.key, f]));

export function stateField(key: string): StateField | undefined {
  return FIELDS_BY_KEY.get(key);
}

/** One control's looks: a field map per state it has one for. A state with
 *  an empty map is a look not yet given any field. */
export type StateLooks = Partial<Record<StateName, Readonly<Record<string, PropValue>>>>;

/** Whether `value` is something `field` can hold. A colour is only known to
 *  be a string here: the file parser and the form model check it with
 *  `Color` (a bad colour in a file drops the field rather than refusing it). */
export function stateValueFits(field: StateField, value: PropValue): boolean {
  switch (field.kind) {
    case "color":
      return typeof value === "string";
    case "number":
      return (
        typeof value === "number" &&
        Number.isFinite(value) &&
        value >= (field.min ?? -Infinity) &&
        value <= (field.max ?? Infinity)
      );
    case "enum":
      return typeof value === "string" && (field.options ?? []).includes(value);
    case "boolean":
      return typeof value === "boolean";
  }
}
