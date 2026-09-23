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
//   Printer      the run-time `Printer.print(doc)`: a PrintDocument's value
//                (pages of lines, each with its font), checked and handed to
//                the view, which renders it into a PrintHost and prints it.

import { FONT_FAMILIES } from "../font-families.ts";
import { controlType, type PropValue } from "./controls/registry.ts";
import type { FormDoc } from "./form-model.ts";

// ── Page setup ─────────────────────────────────────────────────────────────

export type PageOrientation = "portrait" | "landscape";
export type PageMargin = "normal" | "narrow" | "none";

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
export function formAsText(doc: FormDoc): string {
  const { form } = doc;
  const lines = [`Form ${form.name}`];
  lines.push(
    ...rows(
      [
        ["text", form.text],
        ["width", form.width],
        ["height", form.height],
        ["borderStyle", form.borderStyle],
        ["controlBox", form.controlBox],
        ["minButton", form.minButton],
        ["maxButton", form.maxButton],
        ["backColor", form.backColor],
      ],
      "  ",
    ),
  );
  for (const control of doc.controls) {
    const kind = controlType(control.type);
    const defaults = kind.defaultProps(control.name);
    const changed = Object.keys(control.props)
      .filter((key) => control.props[key] !== defaults[key])
      .sort()
      .map((key) => [key, control.props[key] ?? null] as const);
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

// ── The run-time Printer ──────────────────────────────────────────────────

export interface PrinterFont {
  readonly fontName: string;
  readonly fontSize: number;
  readonly fontBold: boolean;
  readonly fontItalic: boolean;
  readonly fontUnderline: boolean;
}

export interface PrinterLine {
  readonly text: string;
  readonly font: PrinterFont;
}

export interface PrinterDoc {
  readonly pages: readonly (readonly PrinterLine[])[];
  readonly orientation: PageOrientation;
  readonly margin: PageMargin;
}

/** A font as a Wren Font's toMap sends it, as a line's print font. */
export function printerFontOf(value: unknown, what: string): PrinterFont {
  const map = (value ?? {}) as Record<string, unknown>;
  const name = map.name === null || map.name === undefined ? "" : String(map.name);
  if (!FONT_FAMILIES.some((f) => f.value === name))
    throw new Error(
      `${what}: the font must be one of ${FONT_FAMILIES.map((f) => JSON.stringify(f.value)).join(", ")}.`,
    );
  const size = Number(map.size);
  if (typeof map.size !== "number" || !Number.isFinite(size) || size <= 0)
    throw new Error(`${what}: the font's size must be a number above 0.`);
  return {
    fontName: name,
    fontSize: size,
    fontBold: map.bold === true,
    fontItalic: map.italic === true,
    fontUnderline: map.underline === true,
  };
}

/** Printer.print(doc[, options]) (M1.13): a PrintDocument's value — its
 *  pages of lines, each with its font — and the options, checked and made
 *  into what the view prints. The options' orientation and margin win over
 *  Print Setup's `setup`. A trailing page nothing was written on (a
 *  `pageBreak()` last) is not sent as a blank sheet; a document with nothing
 *  on it at all is null. A bad value is the program's error, with its line. */
export function printerDocument(
  value: unknown,
  options: unknown,
  setup: PageSetup = DEFAULT_PAGE_SETUP,
): PrinterDoc | null {
  const what = "Printer.print";
  const raw = (value ?? {}) as { pages?: unknown };
  if (!Array.isArray(raw.pages)) throw new Error(`${what} takes a PrintDocument.`);
  const pages = raw.pages.map((page) => {
    if (!Array.isArray(page)) throw new Error(`${what} takes a PrintDocument.`);
    return page.map((line: unknown): PrinterLine => {
      const l = (line ?? {}) as { text?: unknown; font?: unknown };
      return { text: String(l.text ?? ""), font: printerFontOf(l.font, what) };
    });
  });
  const opts = (options ?? {}) as { orientation?: unknown; margin?: unknown };
  if (opts.orientation !== undefined && !isOrientation(opts.orientation))
    throw new Error(`${what}: orientation must be "portrait" or "landscape".`);
  if (opts.margin !== undefined && !isMargin(opts.margin))
    throw new Error(`${what}: margin must be "normal", "narrow" or "none".`);
  while (pages.length > 1 && pages[pages.length - 1]!.length === 0) pages.pop();
  if (pages.every((page) => page.length === 0)) return null;
  return {
    pages,
    orientation: isOrientation(opts.orientation) ? opts.orientation : setup.orientation,
    margin: isMargin(opts.margin) ? opts.margin : setup.margin,
  };
}
