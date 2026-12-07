import { defined } from "../invariants.ts";
// Wrench state looks — the vocabulary (pure, bun-tested, no DOM/VFS at load).
//
// A control may carry a look for each of four interaction states (Hover,
// Pressed, Selected, Focused): a few paint fields that apply while the
// control is in that state. They are stored in the project file, per
// control, as `states:` (form-model.ts), shown in Properties as one section
// per state, and applied at run time as the looks laid over the widget's own
// state styles (the toolkit's state overrides).
//
// A field's value is a scalar, like any stored prop: a colour is its Color
// text (`accent@0.28`, or `#336699/#88aadd` in memory and a { light, dark }
// pair in the file), an opacity a number, the rest a name or a boolean.
// This module only says WHICH states and fields exist and what each takes;
// reading and writing them is the form model's, and lowering them to paint is
// the run-time's.

import type {
  NamedPaintStates,
  PaintRefinementState,
  PaintState,
} from "../../platform/renderer/types.ts";
import { colorThemeValue } from "../../platform/renderer/color-value.ts";
import { readLocalStorage } from "../../platform/storage.ts";
import { Color } from "../../std/color.ts";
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
  "zoom-out",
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

/** How an outline is drawn. */
const LINE_PATTERNS = ["solid", "dashed", "dotted"] as const;

/** The paint fields a state look may set, in Properties order. */
export const STATE_FIELDS: readonly StateField[] = [
  { key: "background", label: "Background", kind: "color" },
  { key: "foreground", label: "Foreground", kind: "color" },
  { key: "border", label: "Border", kind: "color" },
  { key: "outline", label: "Outline", kind: "color" },
  { key: "outlineStyle", label: "Outline Style", kind: "enum", options: LINE_PATTERNS },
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

/** Whether two sets of looks say the same thing: the same states, each with
 *  the same fields and values (field order is not meaning). */
export function sameStateLooks(a: StateLooks, b: StateLooks): boolean {
  if (a === b) return true;
  for (const state of STATE_NAMES) {
    const x = a[state];
    const y = b[state];
    if (x === y) continue;
    if (!x || !y) return false;
    const keys = Object.keys(x);
    if (keys.length !== Object.keys(y).length) return false;
    for (const key of keys) if (!(key in y) || x[key] !== y[key]) return false;
  }
  return true;
}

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

/** `localStorage["yore.wrench.stateDebug"]="1"` → `[wrench-state]` notes
 *  (read per call, never at load, so the module stays headless). */
export function stateDebug(message: string): void {
  if (readLocalStorage("yore.wrench.stateDebug") === "1") console.debug("[wrench-state]", message);
}

/** One state look as the paint refinement the widget keeps: a colour is
 *  parsed the way a colour row's value is (`Color.parse`, so a theme token
 *  stays a token and a `light/dark` pair stays a pair), a border is one
 *  solid pixel and a shadow the toolkit's default drop shadow
 *  (`Style.border` / `Style.shadow`). A field the vocabulary does not know,
 *  holds the wrong kind of value or is not a colour is left out. */
export function lowerStateLook(fields: Readonly<Record<string, PropValue>>): PaintRefinementState {
  const out: { -readonly [K in keyof PaintRefinementState]: PaintRefinementState[K] } = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === null) continue;
    const field = stateField(key);
    if (!field || !stateValueFits(field, value)) {
      stateDebug(
        `${key}: ${JSON.stringify(value)} does not fit ${field?.label ?? "any field"}; skipped.`,
      );
      continue;
    }
    const color = field.kind === "color" ? Color.parse(String(value)) : null;
    if (field.kind === "color" && color === null) {
      stateDebug(`${key} is not a colour; skipped.`);
      continue;
    }
    switch (key) {
      case "background":
        out.background = colorThemeValue(defined(color, "color must exist"));
        break;
      case "foreground":
        out.foreground = colorThemeValue(defined(color, "color must exist"));
        break;
      case "border":
        out.border = {
          width: 1,
          pattern: "solid",
          color: colorThemeValue(defined(color, "color must exist")),
        };
        break;
      case "outline": {
        // One pixel round the box, not taking space, drawn as Outline
        // Style says (solid when it says nothing that fits).
        const style = fields["outlineStyle"];
        const pattern = LINE_PATTERNS.find((p) => p === style) ?? "solid";
        out.outline = {
          width: 1,
          offset: 0,
          pattern,
          color: colorThemeValue(defined(color, "required color")),
        };
        break;
      }
      case "shadow":
        out.shadow = {
          offsetX: 0,
          offsetY: 2,
          blur: 8,
          spread: 0,
          color: colorThemeValue(defined(color, "color must exist")),
        };
        break;
      case "opacity":
        out.opacity = value as number;
        break;
      case "weight":
        out.weight = value as "normal" | "medium" | "bold";
        break;
      case "underline":
        out.underline = value as boolean;
        break;
      case "cursor":
        out.cursor = value as CursorName;
        break;
    }
  }
  return out;
}

/** A control's looks as the state overrides its widget keeps over its own
 *  state styles (`setStateOverrides`): each state's look lowered, a state
 *  with no look, or with a look not yet given a field, left out. */
export function lowerStateLooks(looks: StateLooks): NamedPaintStates {
  const out: { -readonly [K in keyof NamedPaintStates]: NamedPaintStates[K] } = {};
  for (const state of STATE_NAMES) {
    const fields = looks[state];
    if (!fields) continue;
    const lowered = lowerStateLook(fields);
    if (Object.keys(lowered).length) out[state] = lowered;
  }
  return out;
}
