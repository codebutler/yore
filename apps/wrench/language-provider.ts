// Wrench's side of the Wren language service (sdk/wren/language/) — pure,
// bun-tested. What a Wrench project adds to the language: its forms' and
// modules' code, the run-time object model (Form, every control type, Menu,
// the library: Event, Program, Color…), every control and menu item as the
// member of its form it is at run time (M2: a getter on the form's run
// class — `names` inside Book's code, `Forms.Book.names` anywhere else),
// `Forms.<Name>` for each form, and a form's handler names before they are
// written.

import {
  type CodeAction,
  type Definition,
  type LangClass,
  type LangDiagnostic,
  type LangGlobal,
  type LangHandler,
  type LangMember,
  type LanguageProvider,
  type SourceUnit,
  type SymbolInfo,
  type TypeRef,
} from "../../sdk/wren/language/types.ts";
import { FORM_OBJECT, handlerName } from "../../sdk/wren/runtime/code-model.ts";
import { controlClass, menuClass, wrenchClasses } from "../../sdk/wren/runtime/object-model.ts";
import { WRENCH_DESCRIPTORS } from "../../sdk/wren/runtime/model/index.ts";
import { bindingLangClass } from "../../sdk/wren/language/library.ts";
import {
  FORM_EVENTS,
  eventObjects,
  menuObjects,
  unreachableHandlers,
} from "../../sdk/wren/runtime/prelude.ts";
import { CONTROL_TYPES, controlType } from "../../sdk/wren/runtime/controls/registry.ts";
import { closestNames } from "../../sdk/wren/language/diagnostics.ts";
import { validateClassName, validateControlName } from "../../sdk/wren/runtime/form-model.ts";
import { projectNames, type ProjectDoc } from "../../sdk/wren/runtime/project-model.ts";

/** The code action command that adds a control to a form (view.ts runs
 *  it): args `unit` (the form), `type`, `name`. */
export const ADD_CONTROL_COMMAND = "wrench.addControl";

/** The control type a new control handling `event` gets: a Button for a
 *  Click, else the first type in the Toolbox that raises it. */
export function controlTypeFor(event: string): string | null {
  const raises = (type: string) => controlType(type).events.some((e) => e.name === event);
  if (raises("Button")) return "Button";
  return CONTROL_TYPES.find((t) => t.events.some((e) => e.name === event))?.type ?? null;
}

/** Fixes for a handler no event reaches (the provider's own rule): the
 *  form's own event (`Form1_Load` → `Form_Load`), or a control that has the
 *  event — the one the name was probably meant for, renamed to, or a new
 *  one by that name. */
export function unreachableHandlerFixes(
  project: ProjectDoc,
  unit: string,
  diagnostic: LangDiagnostic,
): CodeAction[] {
  const form = project.forms.find((f) => f.id === unit);
  if (!form || diagnostic.code !== "unreachable-handler") return [];
  const method = form.doc.code.slice(diagnostic.start, diagnostic.end);
  const shape = /^([A-Za-z_][A-Za-z0-9_]*)_([A-Z][A-Za-z0-9]*)$/.exec(method);
  if (!shape) return [];
  const [, object, event] = shape as unknown as [string, string, string];
  const at = { line: diagnostic.line, col: diagnostic.col };
  const renameTo = (name: string, preferred = false): CodeAction => ({
    title: `Rename to ${name}`,
    kind: "quickfix",
    diagnostic,
    ...(preferred ? { preferred } : {}),
    rename: { unit, at, name },
  });
  if (object === form.doc.form.name) return [renameTo(handlerName(FORM_OBJECT, event), true)];
  const out: CodeAction[] = [];
  const objects = eventObjects(form.doc.controls, form.doc.menus).filter(
    (o) => o.name !== FORM_OBJECT && o.events.includes(event),
  );
  for (const name of closestNames(
    object,
    objects.map((o) => o.name),
  ))
    out.push(renameTo(handlerName(name, event), out.length === 0));
  const type = controlTypeFor(event);
  if (type && !validateControlName(form.doc, object))
    out.push({
      title: `Add a ${controlType(type).label} named ${object}`,
      kind: "quickfix",
      diagnostic,
      command: { id: ADD_CONTROL_COMMAND, args: { unit, type, name: object } },
    });
  return out;
}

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

/** M2's naming rules for a rename the language service plans: a control or
 *  menu item is unique on its form (validateControlName); a form's or
 *  module's class is a capitalized name unique in the project. `name` null
 *  asks whether the symbol can be renamed at all. */
export function wrenchRenameRule(
  project: ProjectDoc,
  symbol: SymbolInfo,
  name: string | null,
): string | null {
  if (symbol.definition?.kind === "provider") {
    const ref = parseControlRef(symbol.definition.ref);
    const form = ref ? project.forms.find((f) => f.id === ref.formId) : undefined;
    if (!ref || !form) return `${symbol.name} can't be renamed from code.`;
    return name === null ? null : validateControlName(form.doc, name, ref.controlId);
  }
  if (symbol.kind === "class" && name !== null) {
    const form = project.forms.find((f) => f.doc.form.name === symbol.name);
    if (form) return validateClassName(name, undefined, projectNames(project, form.id));
    const mod = project.modules.find((m) => m.name === symbol.name);
    if (mod) return validateClassName(name, undefined, projectNames(project, mod.id), "a module");
  }
  return null;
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
    help: { wrenClass: "Form" },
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

/** What a handler's `e` is: a control's event is its widget's sample (a
 *  PressSample, a KeySample …) and the form's its window's; a drag is
 *  Wrench's DragEvent; a menu item's Click an Event. Form_Load(arg) gets
 *  showDialog's argument and Form_Unload nothing, so neither is typed. */
export function eventClass(
  object: "control" | "form" | "menu",
  event: string,
  sample: string | null,
): string | null {
  if (sample) return sample;
  if (event.startsWith("Drag") || event === "Drop") return "DragEvent";
  return object === "menu" ? "Event" : null;
}

function handlerParamType(
  controlTypeName: string | null,
  object: string,
  event: string,
): TypeRef | null {
  const kind = controlTypeName !== null ? "control" : object === FORM_OBJECT ? "form" : "menu";
  const sample =
    kind === "control"
      ? controlType(controlTypeName!).sampleOf(event)
      : kind === "form"
        ? (FORM_EVENTS.find((e) => e.name === event)?.sample ?? null)
        : null;
  const className = eventClass(kind, event, sample);
  return className ? { className } : null;
}

/** What every form's run class adds to the toolkit Form (prelude.ts's
 *  FORM_RUN_MEMBERS): Wrench's designer-bound members, until the control
 *  list is toolkit API and Menu and Printer are TypeScript. */
export function formRunMembers(): LangMember[] {
  const widgets: TypeRef = { className: "List", element: { className: "Widget" } };
  const member = (
    name: string,
    kind: "getter" | "setter" | "method",
    params: readonly string[],
    typed: string,
    description: string,
    returns?: TypeRef,
  ): LangMember => ({
    name,
    kind,
    isStatic: false,
    display:
      kind === "method"
        ? `${name}(${params.join(", ")})`
        : kind === "setter"
          ? `${name}=(value)`
          : name,
    typed,
    description,
    ...(returns ? { returns } : {}),
    params: params.map((p) => ({ name: p })),
  });
  return [
    member("visible", "getter", [], "visible: bool", "Whether the form's window is showing.", {
      className: "Bool",
    }),
    member(
      "visible",
      "setter",
      ["value"],
      "visible=(value: bool)",
      "Shows the form (true) or hides it (false).",
    ),
    member(
      "controls",
      "getter",
      [],
      "controls: List<Widget>",
      "Every control on the form, in Tab order (run-time ones included), as a List.",
      widgets,
    ),
    member(
      "group",
      "method",
      ["name"],
      "group(name: string) → List<Widget>",
      'Every control on the form whose Group is name, in Tab order, as a List: for (key in this.group("digits")) …',
      widgets,
    ),
    member(
      "add",
      "method",
      ["control"],
      "add(control: Widget) → Widget",
      "Puts a control made at run time (Button.new()) on the form at its left and top.",
      { className: "Widget" },
    ),
    member(
      "add",
      "method",
      ["control", "container"],
      "add(control: Widget, container: Widget) → Widget",
      "Puts a control made at run time inside a GroupBox, PictureBox, Row or Column on the form.",
      { className: "Widget" },
    ),
    member(
      "remove",
      "method",
      ["control"],
      "remove(control: Widget)",
      "Takes a control off the form. It keeps its properties and blocks and can be added again.",
    ),
    member(
      "printForm",
      "method",
      [],
      "printForm()",
      "Prints the form's client area as it looks now, using Print Setup's page.",
    ),
    member(
      "popup",
      "method",
      ["menu"],
      "popup(menu: Menu | List<Menu>)",
      "Pops up a menu — a Menu (its items) or a List of Menus — at the mouse. A click runs the item's Click as the next event.",
    ),
    member(
      "popup",
      "method",
      ["menu", "x", "y"],
      "popup(menu: Menu | List<Menu>, x: num, y: num)",
      "Pops up a menu at x, y in the form's client area (pixels).",
    ),
  ];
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
        ...formRunMembers(),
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
      const typeOf = new Map(form.doc.controls.map((c) => [c.name, c.type]));
      return eventObjects(form.doc.controls, form.doc.menus).flatMap((o) =>
        o.events.map((event) => ({
          name: handlerName(o.name, event),
          params: o.params?.[event] ?? [],
          paramTypes: [handlerParamType(typeOf.get(o.name) ?? null, o.name, event)],
          description: `The handler for ${o.name}'s ${event} event.`,
          // A control's or menu item's handler follows its name.
          ...(o.name === FORM_OBJECT ? {} : { object: o.name }),
        })),
      );
    },
    checkRename: (symbol, name) => wrenchRenameRule(project(), symbol, name),
    codeActions: (unit, diagnostic) => unreachableHandlerFixes(project(), unit, diagnostic),
    // A new handler goes in the form's class; a module has none.
    handlerClass: (unit) => project().forms.find((f) => f.id === unit)?.doc.form.name ?? null,
    classRole(className) {
      const p = project();
      if (p.forms.some((f) => f.doc.form.name === className)) return "form";
      return p.modules.some((m) => m.name === className) ? "module" : null;
    },
    // A handler-shaped method no object's event calls (M1.1): its name is
    // Wrench's convention, so the rule is Wrench's. The service's own rules
    // cover a misspelt control and a member a control hides.
    diagnostics(unit): LangDiagnostic[] {
      const form = project().forms.find((f) => f.id === unit);
      if (!form) return [];
      const code = form.doc.code;
      return unreachableHandlers({ name: form.doc.form.name, ...form.doc }).map((w) => {
        const lineStart = code.lastIndexOf("\n", w.start - 1) + 1;
        const col = w.start - lineStart + 1;
        return {
          unit,
          start: w.start,
          end: w.end,
          line: w.line,
          col,
          endCol: col + (w.end - w.start),
          severity: "warning",
          code: "unreachable-handler",
          message: w.message,
        };
      });
    },
  };
}
