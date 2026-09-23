// Wrench's side of the Wren language service (js/wren/language/) — pure,
// bun-tested. What a Wrench project adds to the language: its forms' and
// modules' code, the run-time object model (Form, every control type, Menu,
// the library: Event, Program, Color…), every control and menu item as the
// module variable it is at run time (`var Names = ListBox.new_(…)` — so a
// control of ANY form is a bare name), `Forms.<Name>` for each form, and a
// form's handler names before they are written.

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
import {
  FORM_RUNTIME_PROPS,
  MENU_RUNTIME_PROPS,
  controlClass,
  menuClass,
  runtimeProps,
  wrenchClasses,
  type ModelClass,
  type ModelMember,
  type RuntimeProp,
  type RuntimePropKind,
} from "../../wrench-runtime/object-model.ts";
import { eventObjects, menuObjects } from "../../wrench-runtime/prelude.ts";
import { CONTROL_TYPES, controlType } from "../../wrench-runtime/controls/registry.ts";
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

/** The Wren class a run-time property reads as. */
const PROP_CLASS: Record<RuntimePropKind, string> = {
  string: "String",
  number: "Num",
  boolean: "Bool",
  color: "String",
  font: "Font",
};

/** Each Wrench class's property types, by property name. */
function propTypes(): Map<string, Map<string, string>> {
  const types = (props: readonly RuntimeProp[]) =>
    new Map(props.map((p) => [p.key, PROP_CLASS[p.kind]]));
  return new Map([
    ["Form", types(FORM_RUNTIME_PROPS)],
    ["Menu", types(MENU_RUNTIME_PROPS)],
    ...CONTROL_TYPES.map((t) => [t.label, types(runtimeProps(t.props))] as const),
  ]);
}

function modelMember(cls: string, m: ModelMember, types?: ReadonlyMap<string, string>): LangMember {
  const name = m.kind === "event" ? m.signature.replace(/\(.*$/, "") : m.name;
  // `Button.new()` makes a Button.
  const constructs = m.isStatic && m.name === "new";
  const returns = constructs ? cls : m.kind === "property" ? types?.get(m.name) : undefined;
  return {
    name,
    kind: constructs
      ? "constructor"
      : m.kind === "property"
        ? "getter"
        : m.kind === "event"
          ? "event"
          : m.kind === "constant"
            ? "constant"
            : "method",
    isStatic: Boolean(m.isStatic || m.kind === "constant"),
    display: m.kind === "constant" ? `${m.name} = ${m.value}` : m.signature,
    ...(m.readOnly ? { typed: `${m.signature} (read-only)` } : {}),
    ...(m.description ? { description: m.description } : {}),
    ...(returns ? { returns: { className: returns } } : {}),
    definition: { kind: "declaration", className: cls, member: name },
  };
}

/** Where the model's classes inherit (the prelude declares `KeyEvent is
 *  Event`, …); everything else is an Object. */
const MODEL_SUPERCLASS: Readonly<Record<string, string>> = {
  KeyEvent: "Event",
  MouseEvent: "Event",
  DragEvent: "Event",
};

function modelClass(cls: ModelClass, types?: ReadonlyMap<string, string>): LangClass {
  return {
    name: cls.name,
    origin: "model",
    superclass: MODEL_SUPERCLASS[cls.name] ?? "Object",
    description: cls.description,
    members: cls.members.map((m) => modelMember(cls.name, m, types)),
    help: { wrenClass: cls.name, objectModel: WRENCH_OBJECT_MODEL },
    definition: { kind: "declaration", className: cls.name },
    library: "Wrench object model",
  };
}

/** Wrench's run-time classes: `Form`, every control type, `Menu` and the
 *  library. */
export function wrenchLangClasses(): LangClass[] {
  const types = propTypes();
  return wrenchClasses().map((cls) => modelClass(cls, types.get(cls.name)));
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
  return {
    units(): SourceUnit[] {
      const p = project();
      return [
        ...p.forms.map((f) => ({ id: f.id, source: f.doc.code, label: f.doc.form.name })),
        ...p.modules.map((m) => ({ id: m.id, source: m.code, label: m.name })),
      ];
    },
    classes: () => [...classes, formsClass(project())],
    globals(): LangGlobal[] {
      const p = project();
      const out: LangGlobal[] = [];
      const seen = new Set<string>();
      for (const f of p.forms) {
        for (const c of f.doc.controls) {
          if (seen.has(c.name)) continue;
          seen.add(c.name);
          const type = controlType(c.type).label;
          out.push({
            name: c.name,
            type: { className: type },
            detail: `${c.name}: ${type}`,
            description: `${controlClass(c.type, c.name).description} On ${f.doc.form.name}.`,
            definition: { kind: "provider", ref: controlRef(f.id, c.id) },
          });
        }
        for (const m of menuObjects(f.doc.menus)) {
          if (seen.has(m.name)) continue;
          seen.add(m.name);
          out.push({
            name: m.name,
            type: { className: "Menu" },
            detail: `${m.name}: Menu`,
            description: `${menuClass(m.name).description} On ${f.doc.form.name}.`,
            definition: { kind: "provider", ref: controlRef(f.id, m.id) },
          });
        }
      }
      out.push({
        name: "Forms",
        kind: "class",
        type: { className: "Forms", static: true },
        detail: "Forms",
        description: "Every form of the project by name: Forms.Detail.show().",
      });
      return out;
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
