// What a designer knows about a control: the shape of the generated
// `sdk/wren/generated/designer/<Widget>.ts` files (plan
// 2026-09-25-wrench-g1.md § G1.3c). Written by the generator from a
// `@wren-control` widget's tags, its `@wren-design` properties and events,
// and the defaults the probe read off a freshly built widget. Pure data.

/** A Properties row's kind (Wrench's PropSpec kinds). */
export type DesignRowKind =
  | "text"
  | "multiline"
  | "number"
  | "boolean"
  | "enum"
  | "color"
  | "font"
  | "list"
  | "path"
  | "readonly";

/** A value a row stores (a `.wrench` file's scalar). */
export type DesignValue = string | number | boolean | null;

/** The default that is the control's own name (a Button's text). */
export const DESIGN_NAME = { name: true } as const;

export interface DesignRow {
  /** The property (and Wren member) the row edits. */
  readonly key: string;
  readonly label: string;
  readonly description: string;
  readonly kind: DesignRowKind;
  /** An enum row's options. */
  readonly options?: readonly { readonly value: string; readonly label: string }[];
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  /** A colour row whose value may be null: the theme's default. */
  readonly theme?: boolean;
  /** Only one control holds it true: on the whole form, or in its container. */
  readonly exclusive?: "form" | "container";
  /** The value a new control starts with. */
  readonly default: DesignValue | typeof DESIGN_NAME;
  /** The widget's fluent setter and its reader. */
  readonly setter: string;
  readonly reader: string;
}

export interface DesignEvent {
  /** The Wren event (`Click`); its hook is `on<name>`. */
  readonly name: string;
  readonly description: string;
  /** The value class the handler's `e` is. */
  readonly sample: string;
}

export interface DesignerControl {
  /** The widget class (`Button`) and its Wren module. */
  readonly widget: string;
  readonly module: string;
  /** Its TypeScript file, for the generic build's import. */
  readonly file: string;
  readonly category: string;
  readonly icon: string;
  readonly size: { readonly width: number; readonly height: number };
  readonly min: { readonly width: number; readonly height: number };
  readonly container: "place" | "flow" | null;
  readonly rows: readonly DesignRow[];
  readonly events: readonly DesignEvent[];
}
