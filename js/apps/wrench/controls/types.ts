// Control registry contract — data + one factory per control. Lives apart
// from registry.ts so a control module can import the shared prop list
// without a circular load (registry.ts imports every control module).

import type { Widget } from "../../../../sdk/gui/toolkit.ts";

export type PropValue = string | number | boolean | null;

/** Drives the Properties pane (F2) AND the generated Wren object (F4). The
 *  union is additive; F1 ships the kinds its two controls need. */
export type PropSpec =
  | { key: string; label: string; kind: "text"; category: string; description: string }
  | { key: string; label: string; kind: "boolean"; category: string; description: string }
  | {
      key: string;
      label: string;
      kind: "number";
      category: string;
      description: string;
      min?: number;
      max?: number;
    }
  | { key: string; label: string; kind: "readonly"; category: string; description: string };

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

/** Common props every visual control carries. `name` and the geometry are
 *  fields on the ControlSpec; they are listed here so the Properties pane
 *  and the Wren object model (F2/F4) read one list. */
export const COMMON_PROPS: readonly PropSpec[] = [
  {
    key: "name",
    label: "(Name)",
    kind: "text",
    category: "Misc",
    description: "The identifier used in code to refer to this control.",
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
    description: "Whether the control is shown at run time.",
  },
];
