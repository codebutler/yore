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
import { pointLabels } from "./label-targets.ts";
import { formFrameLook } from "./form-chrome.ts";
import {
  flowOfControl,
  parentMap,
  slotOf,
  stateLooksOf,
  type ControlSpec,
  type FormDoc,
} from "./form-model.ts";
import { applyFlow, flowHost, placedHost } from "./flow-host.ts";
import { anchoredRect, effectiveAnchors, modesOf, realizedModes } from "./layout.ts";
import { formAsText, type PrintWhat } from "./print-model.ts";

function heading(text: string): Text {
  return new Text(text).style("heading2").size(16).weight(700).m(0).mB(8);
}

/** The form as the designer draws it: its window frame, its colour, and
 *  every control at its place in z-order. */
function formImage(types: ControlRegistry, doc: FormDoc): Widget {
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
export function surfaceImage(types: ControlRegistry, doc: FormDoc): Box {
  return surfaceImageParts(types, doc).box;
}

/** `surfaceImage`, with each control's built instance by id (a placed
 *  UserControl previews its forwarded properties on them, F15.3). */
export function surfaceImageParts(
  types: ControlRegistry,
  doc: FormDoc,
): { box: Box; instances: Map<string, AnyControlInstance> } {
  const instances = new Map<string, AnyControlInstance>();
  const form = new Box().relative().w(doc.form.width).h(doc.form.height).clip();
  // Each control in its container's box, in that container's frame.
  const parents = parentMap(doc.controls);
  const boxes = new Map<string, Widget>();
  const built: { spec: ControlSpec; instance: AnyControlInstance }[] = [];
  const layers = new Map<string, Widget>();
  doc.controls.forEach((control, z) => {
    const kind = types.type(control.type);
    const instance = kind.build("design", control.props);
    instance.setStates(stateLooksOf(control));
    built.push({ spec: control, instance });
    instances.set(control.id, instance);
    form.own(() => instance.dispose());
    const parent = parents.get(control.id) ?? null;
    const flow = parent === null ? null : flowOfControl(doc.controls.find((c) => c.id === parent));
    const box = instance.widget.z(z);
    const modes = realizedModes(
      modesOf(control.props),
      kind.container === true && !flowOfControl(control),
    );
    if (flow) flowHost(box, control, modes);
    else placedHost(box, control, modes);
    if (kind.container) box.overflow("hidden");
    const own = flowOfControl(control);
    if (own) layers.set(control.id, kind.ownFlow ? box : applyFlow(box, own));
    boxes.set(control.id, box);
  });
  // A Label's access key shows underlined, as on the running form.
  pointLabels(types, built);
  for (const control of doc.controls) {
    const parent = parents.get(control.id) ?? null;
    const container = parent === null ? undefined : doc.controls.find((c) => c.id === parent);
    const slot = slotOf(container, control.slot);
    const slotBox = parent === null || slot === null ? null : instances.get(parent)?.slot?.(slot);
    (parent ? (slotBox ?? layers.get(parent) ?? boxes.get(parent)!) : form).child(
      boxes.get(control.id)!,
    );
  }
  // A placed UserControl can be larger than its designed surface (for
  // example at the form's mobile size). Its Fill children follow the actual
  // surface just as they do in a running embedded UserControl.
  const followSize =
    (parent: string | null, was: { width: number; height: number }) =>
    (width: number, height: number) => {
      if (width <= 0 || height <= 0 || (width === was.width && height === was.height)) return;
      for (const control of doc.controls) {
        if ((parents.get(control.id) ?? null) !== parent) continue;
        const host = boxes.get(control.id);
        if (!host) continue;
        const rect = anchoredRect(
          control,
          effectiveAnchors(control.props),
          was,
          { width, height },
          controlShape(control.type).minSize,
        );
        placedHost(host, rect, modesOf(control.props));
      }
    };
  const rootResize = followSize(null, doc.form);
  form.onResize(({ id, width, height }) => {
    if (id === form.id) rootResize(width, height);
  });
  for (const control of doc.controls) {
    if (!doc.controls.some((child) => parents.get(child.id) === control.id)) continue;
    if (flowOfControl(control)) continue;
    const box = boxes.get(control.id)!;
    const resize = followSize(control.id, control);
    box.onResize(({ id, width, height }) => {
      if (id === box.id) resize(width, height);
    });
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
  doc: FormDoc | readonly FormDoc[],
  what: PrintWhat,
  projectName: string,
  modules: readonly PrintModule[] = [],
): Widget {
  const docs: readonly FormDoc[] = Array.isArray(doc) ? doc : [doc as FormDoc];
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
  doc: FormDoc,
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
