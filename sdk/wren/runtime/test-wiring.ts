// Test fixtures only. Wrench wires every event explicitly (a control's or
// the form's `handlers:`, a menu item's `handler:`) and reads nothing from a
// method's name. Many runtime tests are about something else — a form's
// lifecycle, drag and drop, stepping — and write their handlers as
// `button1_Click`; `wireByName` writes the wiring those names describe, so
// such a fixture stays one short block of code. Tests of the wiring itself
// write it out.

import { findClass, FORM_OBJECT, outline } from "./code-model.ts";
import { BUILTIN_CONTROLS } from "./controls/registry.ts";
import type { FormDoc } from "./form-model.ts";
import { FORM_EVENTS } from "./prelude.ts";
import type { ProjectDoc } from "./project-model.ts";

const SHAPE = /^([A-Za-z_][A-Za-z0-9]*)_([A-Z][A-Za-z0-9]*)$/;

/** `doc` with each `<object>_<Event>` method of its class wired to that
 *  object's event (`Form` is the form), unless the event is wired already. */
export function wireFormByName(doc: FormDoc): FormDoc {
  const cls = findClass(outline(doc.code), doc.form.name);
  if (!cls) return doc;
  let form = doc.form;
  let controls = doc.controls;
  let menus = doc.menus;
  for (const m of cls.members) {
    const shape = m.kind === "method" ? SHAPE.exec(m.name) : null;
    if (!shape) continue;
    const [, object, event] = shape as unknown as [string, string, string];
    if (object === FORM_OBJECT) {
      if (!FORM_EVENTS.some((e) => e.name === event) || form.handlers?.[event]) continue;
      form = { ...form, handlers: { ...form.handlers, [event]: m.name } };
      continue;
    }
    const control = controls.find((c) => c.name === object);
    if (control) {
      if (!BUILTIN_CONTROLS.type(control.type).events.some((e) => e.name === event)) continue;
      if (control.handlers?.[event]) continue;
      controls = controls.map((c) =>
        c === control ? { ...c, handlers: { ...c.handlers, [event]: m.name } } : c,
      );
      continue;
    }
    if (event === "Click")
      menus = menus.map((item) =>
        item.name === object && !item.separator && !item.handler
          ? { ...item, handler: m.name }
          : item,
      );
  }
  return { ...doc, form, controls, menus };
}

/** Every form of `p` wired by name (wireFormByName). */
export function wireByName(p: ProjectDoc): ProjectDoc {
  return { ...p, forms: p.forms.map((f) => ({ ...f, doc: wireFormByName(f.doc) })) };
}
