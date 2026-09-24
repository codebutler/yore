// Wrench's side of the Wren language service (js/wren/language/) — pure,
// bun-tested. What a Wrench project adds to the language: its forms' and
// modules' code, the run-time object model (Form, every control type, Menu,
// the library: Event, Program, Color…), every control and menu item as the
// member of its form it is at run time (M2: a getter on the form's run
// class — `names` inside Book's code, `Forms.Book.names` anywhere else),
// `Forms.<Name>` for each form, and a form's handler names before they are
// written.

import {
  type Definition,
  type LangClass,
  type LangGlobal,
  type LangHandler,
  type LangMember,
  type LanguageProvider,
  type SourceUnit,
  type TypeRef,
} from "../../wren/language/types.ts";
import { handlerName } from "../../wrench-runtime/code-model.ts";
import { controlClass, menuClass, wrenchClasses } from "../../wrench-runtime/object-model.ts";
import { WRENCH_DESCRIPTORS } from "../../wrench-runtime/model/index.ts";
import { bindingLangClass } from "../../wren/language/library.ts";
import { eventObjects, menuObjects } from "../../wrench-runtime/prelude.ts";
import { controlType } from "../../wrench-runtime/controls/registry.ts";
import type { ProjectDoc } from "../../wrench-runtime/project-model.ts";

/** Help documents Wrench's classes under this object model. */
export const WRENCH_OBJECT_MODEL = "wrench";

/** A provider definition naming a control in its form's designer. */
export function controlRef(formId: string, controlId: string): string {
  return `control:${formId}:${controlId}`;
}
/** The form and control a `controlRef` names, or null. */
export function parseControlRef(ref: string): { formId: string; controlId: string } | null {
  const m = /^control:([^:]+):(.+)$/.exec(ref);
  return m ? { formId: m[1]!, controlId: m[2]! } : null;
}

/** Wrench's run-time classes, from the binding descriptors the prelude
 *  emits and the runtime dispatches (model/*.ts, each control's class):
 *  Form, Control and every control type, Menu, the Event family and the
 *  library. Inheritance, typed properties and constructors come with them.
 *  Help documents the ones a program names (not Control's bases). */
export function wrenchLangClasses(): LangClass[] {
  const documented = new Set(wrenchClasses().map((c) => c.name));
  return WRENCH_DESCRIPTORS.map((desc) => ({
    ...bindingLangClass(desc, null, "model"),
    ...(documented.has(desc.name)
      ? { help: { wrenClass: desc.name, objectModel: WRENCH_OBJECT_MODEL } }
      : { help: undefined }),
    library: "Wrench object model",
  }));
}

/** `Forms`: each form of the project by its class name. */
function formsClass(project: ProjectDoc): LangClass {
  return {
    name: "Forms",
    origin: "model",
    superclass: "Object",
    description: "Every form of the project by name: Forms.Detail.show().",
    members: project.forms.map(
      (f): LangMember => ({
        name: f.doc.form.name,
        kind: "getter",
        isStatic: true,
        display: f.doc.form.name,
        description: `The form ${f.doc.form.name}. Reading it (or anything on it) loads the form.`,
        returns: { className: f.doc.form.name },
        definition: formDefinition(project, f.id),
      }),
    ),
    help: { wrenClass: "Form", objectModel: WRENCH_OBJECT_MODEL },
    definition: { kind: "declaration", className: "Forms" },
    library: "Wrench object model",
  };
}

/** A form's class in its code, or its designer when the code has none. */
function formDefinition(project: ProjectDoc, formId: string): Definition {
  const form = project.forms.find((f) => f.id === formId);
  const at = form?.doc.code.search(new RegExp(`\\bclass\\s+${form.doc.form.name}\\b`)) ?? -1;
  if (!form || at < 0) return { kind: "provider", ref: `form:${formId}` };
  const before = form.doc.code.slice(0, at);
  const line = before.split("\n").length;
  const col = at - before.lastIndexOf("\n") + "class ".length;
  return { kind: "source", unit: formId, line, col };
}

/** The Event subclass a handler of `event` receives (Event.of_ and the
 *  drag runtime in prelude.ts). */
export function eventClass(event: string): string | null {
  // Form_Load(arg) receives what showDialog(arg) passed, not an Event.
  if (event === "Load") return null;
  if (event === "KeyDown" || event === "KeyUp") return "KeyEvent";
  if (event.startsWith("Mouse")) return "MouseEvent";
  if (event.startsWith("Drag") || event === "Drop") return "DragEvent";
  return "Event";
}

function eventTypeRef(event: string): TypeRef | null {
  const className = eventClass(event);
  return className ? { className } : null;
}

/** A Wrench project's LanguageProvider, over its current state (read on
 *  every query). */
export function wrenchLanguageProvider(project: () => ProjectDoc): LanguageProvider {
  const classes = wrenchLangClasses();
  // A control's description builds its whole object-model page: once per
  // control name and type, not once per query.
  const descriptions = new Map<string, string>();
  const controlDescription = (type: string, name: string) => {
    const id = `${type}:${name}`;
    let text = descriptions.get(id);
    if (text === undefined) descriptions.set(id, (text = controlClass(type, name).description));
    return text;
  };
  const menuDescription = menuClass().description;
  return {
    units(): SourceUnit[] {
      const p = project();
      return [
        ...p.forms.map((f) => ({ id: f.id, source: f.doc.code, label: f.doc.form.name })),
        ...p.modules.map((m) => ({ id: m.id, source: m.code, label: m.name })),
      ];
    },
    classes: () => [...classes, formsClass(project())],
    // A form's controls and menu items are members of its class (the run
    // class's getters), so `this.names`, bare `names` inside the form and
    // `Forms.Book.names` resolve through the form — and only that form's.
    classMembers(className): LangMember[] {
      const form = project().forms.find((f) => f.doc.form.name === className);
      if (!form) return [];
      return [
        ...form.doc.controls.map((c): LangMember => {
          const type = controlType(c.type).label;
          return {
            name: c.name,
            kind: "getter",
            isStatic: false,
            display: c.name,
            typed: `${c.name}: ${type}`,
            description: controlDescription(c.type, c.name),
            returns: { className: type },
            definition: { kind: "provider", ref: controlRef(form.id, c.id) },
          };
        }),
        ...menuObjects(form.doc.menus).map(
          (m): LangMember => ({
            name: m.name,
            kind: "getter",
            isStatic: false,
            display: m.name,
            typed: `${m.name}: Menu`,
            description: menuDescription,
            returns: { className: "Menu" },
            definition: { kind: "provider", ref: controlRef(form.id, m.id) },
          }),
        ),
      ];
    },
    globals(): LangGlobal[] {
      return [
        {
          name: "Forms",
          kind: "class",
          type: { className: "Forms", static: true },
          detail: "Forms",
          description:
            "Every form of the project by name: Forms.Detail.show(), Forms.Detail.button1.",
        },
      ];
    },
    handlers(unit): LangHandler[] {
      const form = project().forms.find((f) => f.id === unit);
      if (!form) return [];
      return eventObjects(form.doc.controls, form.doc.menus).flatMap((o) =>
        o.events.map((event) => ({
          name: handlerName(o.name, event),
          params: o.params?.[event] ?? [],
          paramTypes: [eventTypeRef(event)],
          description: `The handler for ${o.name}'s ${event} event.`,
        })),
      );
    },
  };
}
