// Wrench's side of the Wren language service (sdk/wren/language/) — pure,
// bun-tested. What a Wrench project adds to the language: its forms' and
// modules' code, the run-time object model (every control type, the Event
// family), every control and menu item as the
// member of its form it is at run time (M2: a getter on the form's run
// class — `names` inside Book's code, `Forms.Book.names` anywhere else),
// `Forms.<Name>` for each form, a form's handler names before they are
// written, and the projects it imports (F12: each library module a unit of
// another module, and a problem with an import marked on its line).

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
import { FORM_OBJECT, findClass, handlerName, outline } from "../../sdk/wren/runtime/code-model.ts";
import { eventSpecs } from "../../sdk/wren/runtime/controls/types.ts";
import {
  FORM_EVENTS,
  eventObjects,
  menuObjects,
  unreachableHandlers,
  verbMethods,
} from "../../sdk/wren/runtime/prelude.ts";
import {
  CONTROL_TYPES,
  MENU_DESCRIPTION,
  controlType,
} from "../../sdk/wren/runtime/controls/registry.ts";
import { closestNames } from "../../sdk/wren/language/diagnostics.ts";
import { validateClassName, validateControlName } from "../../sdk/wren/runtime/form-model.ts";
import { projectNames, type ProjectDoc } from "../../sdk/wren/runtime/project-model.ts";
import type { ResolvedLibraries } from "../../sdk/wren/runtime/libraries.ts";

/** A library module's unit id: `lib:<library path>#<module id>`. */
export function libraryUnitId(path: string, moduleId: string): string {
  return `lib:${path}#${moduleId}`;
}

/** The library and module a unit id names, or null for the project's own. */
export function parseLibraryUnit(unit: string): { path: string; moduleId: string } | null {
  if (!unit.startsWith("lib:")) return null;
  const hash = unit.lastIndexOf("#");
  return hash < 0 ? null : { path: unit.slice(4, hash), moduleId: unit.slice(hash + 1) };
}

/** Every module of every library as a unit of another module. */
export function libraryUnits(resolved: ResolvedLibraries | null): SourceUnit[] {
  const out: SourceUnit[] = [];
  for (const lib of resolved?.libraries.values() ?? [])
    for (const m of lib.project.modules)
      out.push({
        id: libraryUnitId(lib.path, m.id),
        source: m.code,
        label: `${lib.title} › ${m.name}`,
        imported: { module: lib.path, library: `the ${lib.title} library` },
      });
  return out;
}

/** The project's import problems on one of its units, as diagnostics on
 *  the import's path. */
export function libraryImportProblems(
  project: ProjectDoc,
  resolved: ResolvedLibraries | null,
  unit: string,
): LangDiagnostic[] {
  const code =
    project.forms.find((f) => f.id === unit)?.doc.code ??
    project.modules.find((m) => m.id === unit)?.code;
  if (code === undefined || !resolved) return [];
  return resolved.problems
    .filter((p) => p.from === null && p.unit === unit)
    .map((p): LangDiagnostic => {
      const lineStart = code.lastIndexOf("\n", p.start - 1) + 1;
      const col = p.start - lineStart + 1;
      return {
        unit,
        start: p.start,
        end: p.end,
        line: p.line,
        col,
        endCol: col + (p.end - p.start),
        severity: "error",
        code: "library-import",
        message: p.message,
      };
    });
}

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

/** `Forms`: each form of the project by its class name. */
function formsClass(project: ProjectDoc): LangClass {
  return {
    name: "Forms",
    origin: "model",
    superclass: "Object",
    description: "Every form of the project by name: Forms.Detail.show().",
    members: [
      ...project.forms.map(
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
      {
        name: "find",
        kind: "method",
        isStatic: true,
        display: "find(formClass, key)",
        typed: "find(formClass: Class, key) → Form",
        description:
          "The loaded copy of a form whose key is key, or null: var note = Forms.find(Note, path).",
        params: [{ name: "formClass" }, { name: "key" }],
      },
    ],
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
 *  PressSample, a KeySample, a DropSample …), the form's its window's and a
 *  menu item's Click its Menu's MenuClickEvent.
 *  Form_Load(arg) gets showDialog's argument and Form_Unload nothing, so
 *  neither is typed. */
export function eventClass(
  object: "control" | "form" | "menu",
  event: string,
  sample: string | null,
): string | null {
  if (sample) return sample;
  return object === "menu" ? "MenuClickEvent" : null;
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
 *  list is toolkit API. */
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
    member(
      "key",
      "getter",
      [],
      "key: any",
      "Which copy of the form this is, as the program names it (a note's path); null until set.",
    ),
    member(
      "key",
      "setter",
      ["value"],
      "key=(value: any)",
      "Names this copy: Forms.find(Note, key) finds it, and Remember Position keeps its place per key.",
    ),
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
  ];
}

/** A Wrench project's LanguageProvider, over its current state (read on
 *  every query). */
export function wrenchLanguageProvider(
  project: () => ProjectDoc,
  libraries: () => ResolvedLibraries | null = () => null,
): LanguageProvider {
  // A control's hover: its class's description, then how its handlers are
  // named (`button1_Click`, …). Once per control name and type.
  const descriptions = new Map<string, string>();
  const controlDescription = (type: string, name: string) => {
    const id = `${type}:${name}`;
    let text = descriptions.get(id);
    if (text === undefined) {
      const desc = controlType(type).desc;
      const handlers = eventSpecs(desc)
        .slice(0, 2)
        .map((e) => `${name}_${e.name}`);
      text = handlers.length
        ? `${desc.description} Its handlers are named for it and the event (${handlers.join(", ")}).`
        : desc.description;
      descriptions.set(id, text);
    }
    return text;
  };
  const menuDescription = MENU_DESCRIPTION;
  return {
    units(): SourceUnit[] {
      const p = project();
      return [
        ...p.forms.map((f) => ({ id: f.id, source: f.doc.code, label: f.doc.form.name })),
        ...p.modules.map((m) => ({ id: m.id, source: m.code, label: m.name })),
        ...libraryUnits(libraries()),
      ];
    },
    classes: () => [formsClass(project())],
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
      const verbs = [
        ...unansweredVerbs(project(), unit),
        ...libraryImportProblems(project(), libraries(), unit),
      ];
      const form = project().forms.find((f) => f.id === unit);
      if (!form) return verbs;
      const code = form.doc.code;
      return [
        ...verbs,
        ...unreachableHandlers({ name: form.doc.form.name, ...form.doc }).map(
          (w): LangDiagnostic => {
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
          },
        ),
      ];
    },
  };
}

/** The project's declared verbs (Project Properties ▸ Scripting) that no
 *  `Verbs` static method answers, marked on unit `unit` if it is where they
 *  belong: the `class Verbs` line, or — with no Verbs class anywhere — the
 *  startup form's (or first module's) class line. */
export function unansweredVerbs(project: ProjectDoc, unit: string): LangDiagnostic[] {
  const declared = project.project.app.verbs;
  if (!declared.length) return [];
  const units = [
    ...project.forms.map((f) => ({ id: f.id, code: f.doc.code, name: f.doc.form.name })),
    ...project.modules.map((m) => ({ id: m.id, code: m.code, name: m.name })),
  ];
  const answered = verbMethods(units);
  const missing = declared.filter((v) => !answered.has(v.name));
  if (!missing.length) return [];
  const home =
    units.find((u) => findClass(outline(u.code), "Verbs")) ??
    units.find((u) => u.id === project.project.startup) ??
    units[0];
  if (!home || home.id !== unit) return [];
  const cls = findClass(outline(home.code), "Verbs") ?? findClass(outline(home.code), home.name);
  const at = cls ? home.code.indexOf(cls.name, cls.start) : 0;
  const lineStart = home.code.lastIndexOf("\n", at - 1) + 1;
  const line = home.code.slice(0, at).split("\n").length;
  const col = at - lineStart + 1;
  const width = cls ? cls.name.length : 1;
  return missing.map(
    (v): LangDiagnostic => ({
      unit,
      start: at,
      end: at + width,
      line,
      col,
      endCol: col + width,
      severity: "warning",
      code: "unanswered-verb",
      message: `The app declares the verb ${v.name}, but nothing answers it: add \`static ${v.name}(args)\` to class Verbs.`,
    }),
  );
}
