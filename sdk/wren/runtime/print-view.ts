import { defined } from "../invariants.ts";
// Wrench's printouts — widgets only. Each builder returns a fresh subtree for
// its window's `printContent` (it never shows on screen); what goes on the pages is
// decided in print-model.ts and by the caller.
//
//   printJob       Print…: the chosen sections, each after the first on a new
//                  page — the form image (the designer's frame around the
//                  controls, without grid, handles or overlays), the code and
//                  the form as text (monospace listings that wrap at the page
//                  edge).
//
// A page break is a fragmentation hint on a child in BLOCK flow, so every
// section and page is a plain (block) Box; only the form image's own row is
// flex, so the frame shrinks to the form instead of stretching to the page.

import {
  Box,
  foregroundColor as fg,
  signal,
  windowColor as bgWindow,
  type Widget,
  Text,
} from "../../gui/toolkit.ts";
import { makeWindowFramePreview } from "../../gui/internal/widgets/window-frame-preview.ts";
import { colorOf } from "./controls/appearance.ts";
import {
  controlShape,
  type AnyControlInstance,
  type ControlRegistry,
} from "./controls/registry.ts";
import { formFrameLook } from "./form-chrome.ts";
import {
  flowOfControl,
  parentMap,
  slotOf,
  stateLooksOf,
  type ControlSpec,
  type WindowDoc,
} from "./form-model.ts";

import { rowControls } from "./control-source.ts";
import { templateOf } from "./repeater-model.ts";
import { applyFlow, flowHost, placedHost } from "./flow-host.ts";
import { axisAnchors, leadControl, modesOf, realizedModes } from "./layout.ts";
import { formAsText, type PrintWhat } from "./print-model.ts";

function heading(text: string): Text {
  return new Text(text).style("heading2").size(16).weight(700).m(0).mB(8);
}

/** The form as the designer draws it: its window frame, its colour, and
 *  every control at its place in z-order. */
function formImage(types: ControlRegistry, doc: WindowDoc): Widget {
  const form = surfaceImage(types, doc)
    .background(colorOf(doc.form.backColor) ?? bgWindow())
    .foreground(fg());
  const frame = makeWindowFramePreview(form)
    .bindLook(signal(formFrameLook(doc.form)))
    .bindClientSize(signal({ width: doc.form.width, height: doc.form.height }));
  return new Box().flexRow().items("start").child(frame);
}

/** A form's (or a UserControl's, F15) surface as the designer draws it:
 *  every control at its place in z-order, built in design mode, in a box of
 *  the surface's size. Disposing the box disposes them. */
export function surfaceImage(types: ControlRegistry, doc: WindowDoc): Box {
  return surfaceImageParts(types, doc).box;
}

/** `surfaceImage`, with each control's built instance by id (a placed
 *  UserControl previews its forwarded properties on them, F15.3). */
export function surfaceImageParts(
  types: ControlRegistry,
  doc: WindowDoc,
): { box: Box; instances: Map<string, AnyControlInstance> } {
  const instances = new Map<string, AnyControlInstance>();
  const form = new Box().relative().w(doc.form.width).h(doc.form.height).clip();
  // Each control in its container's box, in that container's frame.
  const parents = parentMap(doc.controls);
  // One control that hugs gives the surface its size, as when it runs.
  const layoutModes = (control: ControlSpec) =>
    realizedModes(
      modesOf(control.props),
      types.type(control.type).container === true && !flowOfControl(control),
    );
  const lead = leadControl(
    doc.controls.filter((c) => (parents.get(c.id) ?? null) === null),
    doc.form,
    layoutModes,
  );
  if (lead) form.flexCol().items("start");
  // A list's template is drawn as one row of it, inside the list: its
  // widget builds its rows itself and takes no children.
  const rows = new Map<string, { size: { width: number; height: number }; lead: string | null }>();
  for (const container of doc.controls) {
    if (!templateOf(container.type)) continue;
    const row = rowControls(doc.controls, container);
    if (!row.controls.length) continue;
    const top = row.controls.filter((c) => c.parent === undefined);
    rows.set(container.id, {
      size: row.size,
      lead: leadControl(top, row.size, layoutModes)?.id ?? null,
    });
  }
  const boxes = new Map<string, Widget>();
  const layers = new Map<string, Widget>();
  doc.controls.forEach((control, z) => {
    const kind = types.type(control.type);
    const instance = kind.build("design", control.props);
    instance.setStates(stateLooksOf(control));

    instances.set(control.id, instance);
    form.own(() => {
      instance.dispose();
    });
    const parent = parents.get(control.id) ?? null;
    const container = parent === null ? undefined : doc.controls.find((c) => c.id === parent);
    const flow = parent === null ? null : flowOfControl(container);
    const box = instance.widget.z(z);
    const inRow = parent === null ? undefined : rows.get(parent);
    const modes = layoutModes(control);
    // Anchored in its frame (a placed UserControl can be larger than its
    // designed surface, at the form's mobile size, say): the form's or its
    // container's designed size. A slot's size only its layout knows, so a
    // control in one keeps its top-left.
    const frame =
      parent === null
        ? doc.form
        : (inRow?.size ?? (slotOf(container, control.slot) === null ? container : null));
    if (flow || control === lead || inRow?.lead === control.id) flowHost(box, control, modes);
    else
      placedHost(
        box,
        {
          rect: control,
          frame: frame ?? null,
          anchors: axisAnchors(control.props),
          min: controlShape(control.type).minSize,
        },
        modes,
      );
    if (kind.container) box.overflow("hidden");
    const own = flowOfControl(control);
    if (own) layers.set(control.id, kind.ownFlow ? box : applyFlow(box, own));
    const row = rows.get(control.id);
    if (row && instance.designRows) {
      const slot = new Box().relative().flexNone().w(row.size.width).clip();
      if (row.lead === null) slot.h(row.size.height);
      else slot.flexCol().items("start");
      instance.designRows({ kind: "template", rows: [slot] });
      layers.set(control.id, slot);
    }
    boxes.set(control.id, box);
  });
  for (const control of doc.controls) {
    const parent = parents.get(control.id) ?? null;
    const container = parent === null ? undefined : doc.controls.find((c) => c.id === parent);
    const slot = slotOf(container, control.slot);
    const slotBox = parent === null || slot === null ? null : instances.get(parent)?.slot?.(slot);
    (parent
      ? (slotBox ??
        layers.get(parent) ??
        defined(boxes.get(parent), "boxes.get(parent) must exist"))
      : form
    ).child(defined(boxes.get(control.id), "boxes.get(control.id) must exist"));
  }
  return { box: form, instances };
}

function listing(text: string): Text {
  return new Text(text).style("codeBlock").codeFont().preWrap().size(12).lineHeight(1.35).m(0);
}

/** A module in a printout: its code is all it has. */
export interface PrintModule {
  readonly name: string;
  readonly code: string;
}

/** Print…: the sections `what` asks for, in VB6's order — for one form, or
 *  (Range: Project) every form, then every module's code. */
export function printJob(
  types: ControlRegistry,
  doc: WindowDoc | readonly WindowDoc[],
  what: PrintWhat,
  projectName: string,
  modules: readonly PrintModule[] = [],
): Widget {
  const docs: readonly WindowDoc[] = Array.isArray(doc) ? doc : [doc as WindowDoc];
  const sections = docs.flatMap((d) => formSections(types, d, what, projectName));
  if (what.code)
    for (const m of modules)
      sections.push(
        new Box().children([heading(`${projectName} — ${m.name} (Code)`), listing(m.code)]),
      );
  sections.forEach((section, index) => {
    if (index) section.pageBreakBefore();
  });
  return new Box().foreground(fg()).children(sections);
}

function formSections(
  types: ControlRegistry,
  doc: WindowDoc,
  what: PrintWhat,
  projectName: string,
): Widget[] {
  const name = doc.form.name;
  const sections: Widget[] = [];
  if (what.formImage)
    sections.push(new Box().children([heading(`${projectName} — ${name}`), formImage(types, doc)]));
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
