// Wrench's printouts — widgets only. Each builder returns a fresh subtree for
// a `PrintHost` to print (it never shows on screen); what goes on the pages is
// decided in print-model.ts and by the caller.
//
//   printJob       Print…: the chosen sections, each after the first on a new
//                  page — the form image (the designer's frame around the
//                  controls, without grid, handles or overlays), the code and
//                  the form as text (monospace listings that wrap at the page
//                  edge).
//   printerPages   the run-time Printer's document: one block per page, one
//                  line per `Printer.print`, each in the font it was printed
//                  with (the controls' own Font mapping, controls/appearance).
//
// A page break is a fragmentation hint on a child in BLOCK flow, so every
// section and page is a plain (block) Box; only the form image's own row is
// flex, so the frame shrinks to the form instead of stretching to the page.

import {
  Box,
  CodeBlock,
  Heading,
  Label,
  WindowFramePreview,
  foregroundColor as fg,
  hexColor,
  signal,
  transparentColor,
  windowColor as bgWindow,
  type Widget,
} from "../../sdk/gui/toolkit.ts";
import { HEX_COLOR, appearance } from "./controls/appearance.ts";
import { controlType } from "./controls/registry.ts";
import { formFrameLook } from "./form-chrome.ts";
import { flowOfControl, parentMap, type FormDoc } from "./form-model.ts";
import { flowHost, flowLayer, placedHost } from "./flow-host.ts";
import { modesOf, realizedModes } from "./layout.ts";
import { formAsText, type PrintWhat, type PrinterDoc } from "./print-model.ts";

function heading(text: string): Heading {
  return new Heading(2, text).size(16).weight(700).m(0).mB(8);
}

/** The form as the designer draws it: its window frame, its colour, and
 *  every control at its place in z-order. */
function formImage(doc: FormDoc): Widget {
  const form = new Box()
    .relative()
    .w(doc.form.width)
    .h(doc.form.height)
    .clip()
    .bg(
      doc.form.backColor && HEX_COLOR.test(doc.form.backColor)
        ? hexColor(doc.form.backColor)
        : bgWindow(),
    )
    .color(fg());
  // Each control in its container's box, in that container's frame.
  const parents = parentMap(doc.controls);
  const boxes = new Map<string, Box>();
  const layers = new Map<string, Box>();
  doc.controls.forEach((control, z) => {
    const kind = controlType(control.type);
    const instance = kind.build("design", control.props);
    form.own(() => instance.dispose());
    const parent = parents.get(control.id) ?? null;
    const flow = parent === null ? null : flowOfControl(doc.controls.find((c) => c.id === parent));
    const box = new Box().z(z).child(instance.widget);
    const modes = realizedModes(modesOf(control.props), kind.container === true && !kind.flow);
    if (flow) flowHost(box, control, modes);
    else placedHost(box, control, modes);
    if (kind.container) box.overflow("hidden");
    const own = flowOfControl(control);
    if (own) {
      const layer = flowLayer(own);
      layers.set(control.id, layer);
      box.flexCol().child(layer);
    }
    boxes.set(control.id, box);
  });
  for (const control of doc.controls) {
    const parent = parents.get(control.id) ?? null;
    (parent ? (layers.get(parent) ?? boxes.get(parent)!) : form).child(boxes.get(control.id)!);
  }
  const frame = new WindowFramePreview(form)
    .bindLook(signal(formFrameLook(doc.form)))
    .bindClientSize(signal({ width: doc.form.width, height: doc.form.height }));
  return new Box().flexRow().items("start").child(frame);
}

function listing(text: string): CodeBlock {
  return new CodeBlock(text).codeFont().preWrap().size(12).lineHeight(1.35).m(0);
}

/** A module in a printout: its code is all it has. */
export interface PrintModule {
  readonly name: string;
  readonly code: string;
}

/** Print…: the sections `what` asks for, in VB6's order — for one form, or
 *  (Range: Project) every form, then every module's code. */
export function printJob(
  doc: FormDoc | readonly FormDoc[],
  what: PrintWhat,
  projectName: string,
  modules: readonly PrintModule[] = [],
): Widget {
  const docs: readonly FormDoc[] = Array.isArray(doc) ? doc : [doc as FormDoc];
  const sections = docs.flatMap((d) => formSections(d, what, projectName));
  if (what.code)
    for (const m of modules)
      sections.push(
        new Box().children([heading(`${projectName} — ${m.name} (Code)`), listing(m.code)]),
      );
  sections.forEach((section, index) => {
    if (index) section.pageBreakBefore();
  });
  return new Box().color(fg()).children(sections);
}

function formSections(doc: FormDoc, what: PrintWhat, projectName: string): Widget[] {
  const name = doc.form.name;
  const sections: Widget[] = [];
  if (what.formImage)
    sections.push(new Box().children([heading(`${projectName} — ${name}`), formImage(doc)]));
  if (what.code)
    sections.push(
      new Box().children([heading(`${projectName} — ${name} (Code)`), listing(doc.code)]),
    );
  if (what.formAsText)
    sections.push(
      new Box().children([heading(`${projectName} — ${name} (Text)`), listing(formAsText(doc))]),
    );
  return sections;
}

/** The Printer's document, page by page. An empty line keeps its height. */
export function printerPages(doc: PrinterDoc): Widget {
  const pages = doc.pages.map((lines, index) => {
    const page = new Box();
    if (index) page.pageBreakBefore();
    for (const line of lines) {
      const row = new Label(line.text === "" ? " " : line.text).preWrap();
      appearance(row, { foreground: fg(), background: transparentColor() })({ ...line.font });
      page.child(row);
    }
    return page;
  });
  return new Box().color(fg()).children(pages);
}
