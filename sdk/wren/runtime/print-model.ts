// Wrench printing — pure, bun-tested, no DOM/VFS at load.
//
//   PageSetup    what Print Setup… chooses (orientation, margin): the toolkit's
//                closed `PrintOptions` minus the title. IDE-wide, stored with
//                the Options (settings.ts).
//   PrintWhat    what Print… prints: the form image, the code, the form as
//                text — of the current form or module, or of the whole project.
//   formAsText   the form and its controls as a text listing (VB6's "Form As
//                Text"): geometry plus every property that differs from the
//                control's defaults.

import { controlShape, type PropValue } from "./controls/registry.ts";
import { changedProps, type WindowDoc } from "./form-model.ts";
import type { PrintOptions } from "../../gui/toolkit.ts";

// ── Page setup ─────────────────────────────────────────────────────────────

export type PageOrientation = NonNullable<PrintOptions["orientation"]>;
export type PageMargin = NonNullable<PrintOptions["margin"]>;

export interface PageSetup {
  readonly orientation: PageOrientation;
  readonly margin: PageMargin;
}

export const DEFAULT_PAGE_SETUP: PageSetup = { orientation: "portrait", margin: "normal" };

export const ORIENTATIONS: readonly PageOrientation[] = ["portrait", "landscape"];
export const MARGINS: readonly { readonly value: PageMargin; readonly label: string }[] = [
  { value: "normal", label: "Normal (0.75 inch)" },
  { value: "narrow", label: "Narrow (0.4 inch)" },
  { value: "none", label: "None" },
];

export const isOrientation = (value: unknown): value is PageOrientation =>
  value === "portrait" || value === "landscape";
export const isMargin = (value: unknown): value is PageMargin =>
  value === "normal" || value === "narrow" || value === "none";

// ── Print… ─────────────────────────────────────────────────────────────────

/** VB6's Print Range: the module in front (a form, or a module's code), or
 *  every form and module of the project. */
export type PrintRange = "current" | "project";

export interface PrintWhat {
  readonly formImage: boolean;
  readonly code: boolean;
  readonly formAsText: boolean;
  /** Absent is "current". */
  readonly range?: PrintRange;
}

export const DEFAULT_PRINT_WHAT: PrintWhat = {
  formImage: true,
  code: true,
  formAsText: false,
  range: "current",
};

/** Print… needs at least one section ticked. */
export function printsSomething(what: PrintWhat): boolean {
  return what.formImage || what.code || what.formAsText;
}

function literal(value: PropValue): string {
  if (typeof value === "string") return JSON.stringify(value);
  return String(value);
}

function rows(pairs: readonly (readonly [string, PropValue])[], indent: string): string[] {
  const width = Math.max(0, ...pairs.map(([key]) => key.length));
  return pairs.map(([key, value]) => `${indent}${key.padEnd(width)} = ${literal(value)}`);
}

/** The form as text: the form's own settings, then one block per control in
 *  z-order (bottom first) with its geometry and every property that differs
 *  from what a new control of that type starts with. */
export function formAsText(doc: WindowDoc): string {
  const { form } = doc;
  const lines = [`Window ${form.name}`];
  lines.push(
    ...rows(
      [
        ["text", form.text],
        ["width", form.width],
        ["height", form.height],
        ["resizable", form.resizable],
        ["titlebar", form.titlebar],
        ["closable", form.closable],
        ["minimizable", form.minimizable],
        ["maximizable", form.maximizable],
        ["backColor", form.backColor],
      ],
      "  ",
    ),
  );
  for (const control of doc.controls) {
    const kind = controlShape(control.type);
    const changed = Object.entries(changedProps(control))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, value]) => [key, value ?? null] as const);
    lines.push(
      "",
      `  ${kind.label} ${control.name}`,
      ...rows(
        [
          ["left", control.x],
          ["top", control.y],
          ["width", control.width],
          ["height", control.height],
          ["tabIndex", control.tabIndex],
          ...changed,
        ],
        "    ",
      ),
      "  End",
    );
  }
  lines.push("End");
  return lines.join("\n") + "\n";
}
