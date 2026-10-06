// The Print… and Print Setup… dialog bodies — widgets only. index.ts opens
// them in the toolkit dialog (`customDialog`) and acts on what comes back.
//
// Print… offers the useful part of VB6's dialog: Range (Current Module /
// Project), Form Image, Code and Form As Text. Print Quality has no meaning
// for a browser printer.

import {
  Box,
  Checkbox,
  FormRow,
  Label,
  Select,
  foregroundColor as fg,
  type Widget,
} from "../../sdk/gui/toolkit.ts";
import {
  MARGINS,
  isMargin,
  isOrientation,
  type PageSetup,
  type PrintWhat,
} from "../../sdk/wren/runtime/print-model.ts";

export interface DialogBody<T> {
  readonly body: Widget;
  /** What the dialog currently shows. */
  value(): T;
}

/** "Portrait, normal margins" — Print…'s reminder of the page it will use. */
export function pageSetupSummary(page: PageSetup): string {
  const orientation = page.orientation === "portrait" ? "Portrait" : "Landscape";
  const margin = page.margin === "none" ? "no margins" : `${page.margin} margins`;
  return `${orientation}, ${margin}`;
}

export function printDialogBody(initial: PrintWhat, page: PageSetup): DialogBody<PrintWhat> {
  let current = initial;
  const box = (label: string, key: "formImage" | "code" | "formAsText") =>
    new Checkbox(label, initial[key]).onChange((checked) => {
      current = { ...current, [key]: checked };
    });
  const range = new Select([
    { value: "current", label: "Current Module" },
    { value: "project", label: "Project" },
  ])
    .value(initial.range ?? "current")
    .ariaLabel("Range")
    .onChange((value) => {
      current = { ...current, range: value === "project" ? "project" : "current" };
    });
  const body = new Box()
    .flexCol()
    .gap(8)
    .minW(280)
    .children([
      new FormRow("Range:", range, { labelWidth: 70, labelAlign: "left", gap: 8, align: "center" }),
      new Label("Print what:"),
      box("Form Image", "formImage"),
      box("Code", "code"),
      box("Form As Text", "formAsText"),
      new Label(`Page: ${pageSetupSummary(page)} (Print Setup… changes it)`)
        .foreground(fg(0.7))
        .size(12)
        .mT(4),
    ]);
  return { body, value: () => current };
}

export function printSetupBody(initial: PageSetup): DialogBody<PageSetup> {
  let current = initial;
  const orientation = new Select([
    { value: "portrait", label: "Portrait" },
    { value: "landscape", label: "Landscape" },
  ])
    .value(initial.orientation)
    .ariaLabel("Orientation")
    .onChange((value) => {
      if (isOrientation(value)) current = { ...current, orientation: value };
    });
  const margin = new Select(MARGINS)
    .value(initial.margin)
    .ariaLabel("Margins")
    .onChange((value) => {
      if (isMargin(value)) current = { ...current, margin: value };
    });
  const row = (label: string, control: Widget) =>
    new FormRow(label, [control.grow()], { labelWidth: 90, labelAlign: "left", gap: 8 });
  const body = new Box()
    .flexCol()
    .gap(8)
    .minW(300)
    .children([
      row("Orientation", orientation),
      row("Margins", margin),
      new Label("Paper size is the printer's own; choose it in the print dialog.")
        .foreground(fg(0.7))
        .size(12)
        .mT(4),
    ]);
  return { body, value: () => current };
}
