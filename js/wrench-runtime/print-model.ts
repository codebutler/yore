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
//   Printer      the run-time `Printer` object's document — lines (each with
//                the font it was printed in) on pages — as a reducer the
//                runtime's `wrench.printer` host call drives. endDoc hands the
//                finished document to the view, which renders it into a
//                PrintHost and prints it.

import { FONT_FAMILIES } from "./controls/appearance.ts";
import { FONT_KEYS, commonDefaults, controlType, type PropValue } from "./controls/registry.ts";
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
        ["caption", form.caption],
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

export interface PrinterState {
  readonly font: PrinterFont;
  readonly orientation: PageOrientation;
  readonly margin: PageMargin;
  /** Always at least one (the page being written). */
  readonly pages: readonly (readonly PrinterLine[])[];
}

/** The keys `Printer.<key>` reads and writes. `page` is read-only. */
export const PRINTER_PROPS = [...FONT_KEYS, "orientation", "margin"] as const;
export type PrinterProp = (typeof PRINTER_PROPS)[number];

export function printerFont(): PrinterFont {
  const d = commonDefaults("Printer");
  return {
    fontName: String(d.fontName),
    fontSize: Number(d.fontSize),
    fontBold: d.fontBold === true,
    fontItalic: d.fontItalic === true,
    fontUnderline: d.fontUnderline === true,
  };
}

/** A fresh Printer: the default control font, the IDE's page setup. */
export function printerInit(setup: PageSetup = DEFAULT_PAGE_SETUP): PrinterState {
  return {
    font: printerFont(),
    orientation: setup.orientation,
    margin: setup.margin,
    pages: [[]],
  };
}

/** Printer.print(text): one line per call; a "\n" inside starts another. */
export function printerPrint(state: PrinterState, text: string): PrinterState {
  const lines = text.split(/\r\n|\r|\n/).map((line) => ({ text: line, font: state.font }));
  const pages = state.pages.slice();
  pages[pages.length - 1] = [...pages[pages.length - 1]!, ...lines];
  return { ...state, pages };
}

export function printerNewPage(state: PrinterState): PrinterState {
  return { ...state, pages: [...state.pages, []] };
}

/** Printer.page — the page being written, from 1. */
export function printerPage(state: PrinterState): number {
  return state.pages.length;
}

export function printerGet(state: PrinterState, key: string): PropValue {
  if (key === "page") return printerPage(state);
  if (key === "orientation") return state.orientation;
  if (key === "margin") return state.margin;
  if ((FONT_KEYS as readonly string[]).includes(key)) return state.font[key as keyof PrinterFont];
  throw new Error(`Printer has no property ${key}.`);
}

/** Printer.<key> = value. A bad value is the program's error, with its line. */
export function printerSet(state: PrinterState, key: string, value: unknown): PrinterState {
  const what = `Printer.${key}`;
  switch (key) {
    case "fontName": {
      const name = value === null ? "" : String(value);
      if (!FONT_FAMILIES.some((f) => f.value === name))
        throw new Error(
          `${what} must be one of ${FONT_FAMILIES.map((f) => JSON.stringify(f.value)).join(", ")}.`,
        );
      return { ...state, font: { ...state.font, fontName: name } };
    }
    case "fontSize": {
      const size = Number(value);
      if (typeof value !== "number" || !Number.isFinite(size) || size <= 0)
        throw new Error(`${what} must be a number above 0.`);
      return { ...state, font: { ...state.font, fontSize: size } };
    }
    case "fontBold":
    case "fontItalic":
    case "fontUnderline":
      if (typeof value !== "boolean") throw new Error(`${what} must be true or false.`);
      return { ...state, font: { ...state.font, [key]: value } };
    case "orientation":
      if (!isOrientation(value)) throw new Error(`${what} must be "portrait" or "landscape".`);
      return { ...state, orientation: value };
    case "margin":
      if (!isMargin(value)) throw new Error(`${what} must be "normal", "narrow" or "none".`);
      return { ...state, margin: value };
    case "page":
      throw new Error("Printer.page can't be set: newPage() starts the next one.");
    default:
      throw new Error(`Printer has no property ${key}.`);
  }
}

/** Printer.endDoc(): the finished document (null when nothing was printed —
 *  there is nothing to send), and a fresh Printer that keeps the font and
 *  page setup, as VB6's does. A trailing page nothing was printed on (a
 *  `newPage()` just before `endDoc()`) is not sent as a blank sheet. */
export function printerEndDoc(state: PrinterState): {
  readonly doc: PrinterDoc | null;
  readonly next: PrinterState;
} {
  const pages = state.pages.slice();
  while (pages.length > 1 && pages[pages.length - 1]!.length === 0) pages.pop();
  const next: PrinterState = { ...state, pages: [[]] };
  if (pages.every((page) => page.length === 0)) return { doc: null, next };
  return { doc: { pages, orientation: state.orientation, margin: state.margin }, next };
}

/** Printer.killDoc(): throw the document away, keep the settings. */
export function printerKillDoc(state: PrinterState): PrinterState {
  return { ...state, pages: [[]] };
}

/** Whether anything has been printed that endDoc has not sent. */
export function printerPending(state: PrinterState): boolean {
  return state.pages.some((page) => page.length > 0);
}
