// The documentation shape of a scripting object model — the classes an app's
// Wren programs are written against, with their members. An app publishes
// one through its manifest's lazy `objectModel` thunk (Wrench does: its
// forms, controls and library classes), and Help renders it as reference
// pages without importing the app. A type-only leaf.

export interface ObjectModelMember {
  readonly name: string;
  readonly kind: "property" | "method" | "event" | "constant";
  /** How it reads in code: `text`, `addItem(text, index)`, `Button1_KeyDown(keyCode, shift)`. */
  readonly signature: string;
  readonly description: string;
  /** A property code cannot assign. */
  readonly readOnly?: boolean;
  /** A constant's value, as source (`13`, `"#ff0000"`). */
  readonly value?: string;
  /** Reached on the class itself (`MsgBox.show`), not an instance. */
  readonly isStatic?: boolean;
}

export interface ObjectModelClass {
  readonly name: string;
  readonly group: "form" | "control" | "component" | "menu" | "library";
  readonly description: string;
  readonly members: readonly ObjectModelMember[];
}
