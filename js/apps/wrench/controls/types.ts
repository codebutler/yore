// Control registry contract — data + one factory per control. Lives apart
// from registry.ts so a control module can import the shared prop list
// without a circular load (registry.ts imports every control module).

import type { Widget } from "../../../../sdk/gui/toolkit.ts";

export type PropValue = string | number | boolean | null;

export type PropCategory = "Appearance" | "Behavior" | "Font" | "Misc" | "Position";

interface PropSpecBase {
  readonly key: string;
  /** Row label, VB6-cased (`Caption`, `(Name)`). */
  readonly label: string;
  readonly category: PropCategory;
  /** Shown in the Properties window's description pane. */
  readonly description: string;
}

/** Drives the Properties pane (F2) AND the generated Wren object (F4). The
 *  union is additive: F3 adds `font`, `list` and `path` editors. */
export type PropSpec = PropSpecBase &
  (
    | { readonly kind: "text" }
    | { readonly kind: "multiline" }
    | {
        readonly kind: "number";
        readonly min?: number;
        readonly max?: number;
        readonly step?: number;
      }
    | { readonly kind: "boolean" }
    | {
        readonly kind: "enum";
        readonly options: readonly { readonly value: string; readonly label: string }[];
      }
    /** `theme: true` → the value may be null, meaning "follow the theme tokens". */
    | { readonly kind: "color"; readonly theme: boolean }
    | { readonly kind: "readonly" }
  );

export interface EventSpec {
  readonly name: string;
  readonly params: readonly string[];
}

export interface ControlInstance {
  readonly widget: Widget;
  set(prop: string, value: PropValue): void;
  /** Live value at run time (`Text1.text`). */
  get(prop: string): PropValue;
  on(event: string, fire: (args: PropValue[]) => void): void;
  dispose(): void;
}

export type ControlMode = "design" | "run";

export interface ControlType {
  readonly type: string;
  /** Toolbox row. */
  readonly label: string;
  readonly icon: string;
  readonly namePrefix: string;
  readonly defaultSize: { readonly width: number; readonly height: number };
  readonly minSize: { readonly width: number; readonly height: number };
  readonly props: readonly PropSpec[];
  /** First entry = default (double-click) event. */
  readonly events: readonly EventSpec[];
  /** false → Timer-style design tile only. */
  readonly visual: boolean;
  defaultProps(name: string): Record<string, PropValue>;
  build(mode: ControlMode, props: Readonly<Record<string, PropValue>>): ControlInstance;
}

/** The keys every visual control stores in its `props` record, with their
 *  defaults. `name` and the geometry are fields on the ControlSpec. */
export function commonDefaults(name: string): Record<string, PropValue> {
  return {
    caption: name,
    enabled: true,
    visible: true,
    toolTip: "",
    tag: "",
    foreColor: null,
    backColor: null,
    fontSize: 14,
    fontBold: false,
  };
}

/** Common props every visual control carries. Geometry and `name` read and
 *  write ControlSpec fields; the rest live in `props`. The Properties window
 *  and the Wren object model (F4) read this one list. */
export const COMMON_PROPS: readonly PropSpec[] = [
  {
    key: "name",
    label: "(Name)",
    kind: "text",
    category: "Misc",
    description:
      "The identifier code uses for this control. Starts with a capital letter; letters, digits and underscores only.",
  },
  {
    key: "left",
    label: "Left",
    kind: "number",
    category: "Position",
    description: "Distance from the left edge of the form, in pixels.",
  },
  {
    key: "top",
    label: "Top",
    kind: "number",
    category: "Position",
    description: "Distance from the top edge of the form, in pixels.",
  },
  {
    key: "width",
    label: "Width",
    kind: "number",
    category: "Position",
    min: 1,
    description: "Width of the control, in pixels.",
  },
  {
    key: "height",
    label: "Height",
    kind: "number",
    category: "Position",
    min: 1,
    description: "Height of the control, in pixels.",
  },
  {
    key: "enabled",
    label: "Enabled",
    kind: "boolean",
    category: "Behavior",
    description: "Whether the control responds to the user.",
  },
  {
    key: "visible",
    label: "Visible",
    kind: "boolean",
    category: "Behavior",
    description: "Whether the control is shown at run time. The designer always shows it.",
  },
  {
    key: "tabIndex",
    label: "TabIndex",
    kind: "number",
    category: "Behavior",
    min: 0,
    description: "The control's position in the form's Tab order.",
  },
  {
    key: "toolTip",
    label: "ToolTipText",
    kind: "text",
    category: "Misc",
    description: "Text shown when the pointer rests on the control at run time.",
  },
  {
    key: "tag",
    label: "Tag",
    kind: "text",
    category: "Misc",
    description: "Any text you want to keep with the control; code can read it.",
  },
  {
    key: "foreColor",
    label: "ForeColor",
    kind: "color",
    theme: true,
    category: "Appearance",
    description: "Text colour. Theme follows the desktop's light/dark palette.",
  },
  {
    key: "backColor",
    label: "BackColor",
    kind: "color",
    theme: true,
    category: "Appearance",
    description: "Background colour. Theme follows the desktop's light/dark palette.",
  },
  {
    key: "fontSize",
    label: "FontSize",
    kind: "number",
    category: "Font",
    min: 6,
    max: 96,
    description: "Text size, in pixels.",
  },
  {
    key: "fontBold",
    label: "FontBold",
    kind: "boolean",
    category: "Font",
    description: "Whether the text is bold.",
  },
];
