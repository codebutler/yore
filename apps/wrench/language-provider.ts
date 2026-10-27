// Wrench's side of the Wren language service (sdk/wren/language/) — pure,
// bun-tested. What a Wrench project adds to the language: its forms' and
// modules' code, the run-time object model (every control type, the Event
// family), every control, command and popup as the
// member of its form it is at run time (M2: a getter on the form's run
// class — `names` inside Book's code, `Forms.Book.names` anywhere else),
// `Forms.<Name>` for each form, a form's handler names before they are
// written, and the projects it imports (F12: each library module a unit of
// another module, and a problem with an import marked on its line).

import {
  type Definition,
  type LangClass,
  type LangDiagnostic,
  type LangGlobal,
  type LangHandler,
  type LangMember,
  type LanguageProvider,
  type SourceUnit,
  type SymbolInfo,
  type Type,
} from "../../sdk/wren/language/types.ts";
import { findClass, outline } from "../../sdk/wren/runtime/code-model.ts";
import {
  commandObjects,
  eventObjects,
  popupObjects,
  verbMethods,
} from "../../sdk/wren/runtime/prelude.ts";
import {
  COMMAND_DESCRIPTION,
  MENU_DESCRIPTION,
  controlShape,
} from "../../sdk/wren/runtime/controls/registry.ts";
import {
  libraryControlsOf,
  projectControls,
  registryUserControls,
} from "../../sdk/wren/runtime/controls/project-controls.ts";
import type { ControlRegistry } from "../../sdk/wren/runtime/controls/registry.ts";
import {
  forwardedTarget,
  userControlEventClass,
  type UserControlUnit,
} from "../../sdk/wren/runtime/controls/user-control.ts";
import type { ParamType } from "../../sdk/wren/runtime/params.ts";
import { codeProperties } from "../../sdk/wren/runtime/controls/code-properties.ts";
import {
  validateClassName,
  validateControlName,
  type ControlSpec,
} from "../../sdk/wren/runtime/form-model.ts";
import {
  bindingCycles,
  formulaForm,
  formulaUnitId,
  formulaUnits,
  parseFormulaUnit,
} from "./formula-units.ts";
import {
  REPEATER_ITEMS_KEY,
  ROW_INDEX,
  ROW_ITEM,
  repeaterItemType,
  templateMap,
} from "../../sdk/wren/runtime/repeater-model.ts";
import type { WrenLanguageService } from "../../sdk/wren/language/service.ts";
import { printType } from "../../sdk/wren/language/types.ts";
import { parseTypeText, recordLangClasses } from "../../sdk/wren/runtime/record-model.ts";
import {
  exportNeedsMethod,
  projectNames,
  type ProjectDoc,
} from "../../sdk/wren/runtime/project-model.ts";
import {
  libraryUnitId,
  parseLibraryUnit,
  type ResolvedLibraries,
} from "../../sdk/wren/runtime/libraries.ts";

/** A library unit's id, and the library and unit one names (libraries.ts). */
export { libraryUnitId, parseLibraryUnit };

/** Every module and UserControl of every library as a unit of another
 *  module. */
export function libraryUnits(resolved: ResolvedLibraries | null): SourceUnit[] {
  const out: SourceUnit[] = [];
  for (const lib of resolved?.libraries.values() ?? []) {
    const imported = { module: lib.path, library: `the ${lib.title} library` };
    for (const m of lib.project.modules)
      out.push({
        id: libraryUnitId(lib.path, m.id),
        source: m.code,
        label: `${lib.title} › ${m.name}`,
        imported,
      });
    // Its UserControls' classes too (F15.5), under the ids the run uses.
    for (const u of lib.controls)
      out.push({
        id: u.id,
        source: u.doc.code,
        label: `${lib.title} › ${u.doc.form.name}`,
        imported,
      });
  }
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
    designed(project).find((f) => f.id === unit)?.doc.code ??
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

/** Every unit with a designer: the forms, then the UserControls (F15). */
function designed(project: ProjectDoc) {
  return [...project.forms, ...project.userControls];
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

/** M2's naming rules for a rename the language service plans: a control,
 *  command or popup is unique on its form, and a command or popup takes no
 *  reserved toolbar word (validateControlName); a form's or
 *  module's class is a capitalized name unique in the project. `name` null
 *  asks whether the symbol can be renamed at all. */
export function wrenchRenameRule(
  project: ProjectDoc,
  symbol: SymbolInfo,
  name: string | null,
): string | null {
  if (symbol.definition?.kind === "provider") {
    const ref = parseControlRef(symbol.definition.ref);
    const form = ref ? designed(project).find((f) => f.id === ref.formId) : undefined;
    if (!ref || !form) return `${symbol.name} can't be renamed from code.`;
    return name === null ? null : validateControlName(form.doc, name, ref.controlId);
  }
  if (symbol.kind === "class" && name !== null) {
    const form = designed(project).find((f) => f.doc.form.name === symbol.name);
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
          returns: { kind: "class", name: f.doc.form.name },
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

function terminalClass(): LangClass {
  return {
    name: "Terminal",
    origin: "model",
    superclass: "Object",
    description: "The terminal attached to this program: arguments, line input and output.",
    members: [
      {
        name: "args",
        kind: "getter",
        isStatic: true,
        display: "args",
        typed: "args: List<String>",
        description: "Arguments after the app name when opened from a terminal.",
        returns: { kind: "class", name: "List", args: [{ kind: "class", name: "String" }] },
      },
      {
        name: "readLine",
        kind: "method",
        isStatic: true,
        display: "readLine()",
        typed: "readLine() → String or Null",
        description: "Wait for a line of input; null means end of input.",
        params: [],
      },
      {
        name: "write",
        kind: "method",
        isStatic: true,
        display: "write(text)",
        typed: "write(text: String)",
        description: "Write text to the terminal without adding a newline.",
        params: [{ name: "text", type: { kind: "class", name: "String" } }],
      },
    ],
  };
}

/** `UserControl`: what a UserControl's class is (`class Rating is
 *  UserControl`). Each placed one is an object of its class, embedded in the
 *  form that places it (F15). */
function userControlClass(): LangClass {
  const widgets: Type = { kind: "class", name: "List", args: [{ kind: "class", name: "Widget" }] };
  return {
    name: "UserControl",
    origin: "model",
    superclass: "Object",
    description:
      "A control made of controls: its surface is designed like a form, and each one a form places is an object of its class, with its own controls and fields.",
    members: [
      {
        name: "controls",
        kind: "getter",
        isStatic: false,
        display: "controls",
        typed: "controls: List<Widget>",
        description: "Every control on its surface, in Tab order, as a List.",
        returns: widgets,
      },
      {
        name: "group",
        kind: "method",
        isStatic: false,
        display: "group(name)",
        typed: "group(name: string) → List<Widget>",
        description: "Every control on its surface whose Group is name, in Tab order, as a List.",
        params: [{ name: "name" }],
        returns: widgets,
      },
      // The placing control's own members (prelude.ts PLACED_MEMBERS).
      ...(
        [
          [
            "visible",
            "Bool",
            "Whether it shows on the form that placed it (its Visible row there).",
          ],
          ["enabled", "Bool", "Whether it takes clicks, keys and focus (its Enabled row there)."],
          [
            "width",
            "Num",
            "Its width on the form that placed it, in pixels (its Width row there).",
          ],
          [
            "height",
            "Num",
            "Its height on the form that placed it, in pixels (its Height row there).",
          ],
          ["tag", null, "A value of your own kept with it (its Tag row there)."],
        ] as const
      ).flatMap(([n, type, about]): LangMember[] => [
        {
          name: n,
          kind: "getter",
          isStatic: false,
          display: n,
          typed: `${n}: ${type ?? "any"}`,
          description: about,
          ...(type ? { returns: { kind: "class" as const, name: type } } : {}),
        },
        {
          name: n,
          kind: "setter",
          isStatic: false,
          display: `${n}=(value)`,
          typed: `${n}=(value: ${type ?? "any"})`,
          description: about,
          params: [{ name: "value" }],
        },
      ]),
      {
        name: "raise",
        kind: "method",
        isStatic: false,
        display: "raise(event, fields)",
        typed: "raise(event: string, fields: Map)",
        description:
          'Raises one of the events it declares (its Raises list) to the form that placed it: raise("Changed", {"value": 3}). The form\'s handler gets the fields and e.source.',
        params: [{ name: "event" }, { name: "fields" }],
      },
      {
        name: "raise",
        kind: "method",
        isStatic: false,
        display: "raise(event)",
        typed: "raise(event: string)",
        description: "Raises one of the events it declares, carrying nothing but e.source.",
        params: [{ name: "event" }],
      },
    ],
    definition: { kind: "declaration", className: "UserControl" },
    library: "Wrench object model",
  };
}

/** A typed parameter's Wren class (G3's words), or null for any value. */
function paramClass(type: ParamType): Type | undefined {
  const name = {
    string: "String",
    int: "Num",
    num: "Num",
    bool: "Bool",
    list: "List",
    record: "Map",
  }[type as Exclude<ParamType, "any">];
  return name ? { kind: "class", name } : undefined;
}

/** The Wren class a Properties row edits (a forwarded property's type). */
function rowClass(kind: string): Type | undefined {
  const name = {
    text: "String",
    multiline: "String",
    number: "Num",
    boolean: "Bool",
    enum: "String",
    color: "Color",
    font: "Font",
    list: "String",
    path: "String",
  }[kind];
  return name ? { kind: "class", name } : undefined;
}

/** Each event a UserControl raises, as the class its handler's e is
 *  (`RatingChangedEvent`: source, then the fields it carries). */
function userControlEventClasses(units: readonly UserControlUnit[]): LangClass[] {
  return units.flatMap((u) =>
    (u.doc.form.raises ?? []).map(
      (e): LangClass => ({
        name: userControlEventClass(u.doc.form.name, e.name),
        origin: "model",
        superclass: "Object",
        description: `What a form's handler for ${u.doc.form.name}'s ${e.name} gets.`,
        members: [
          {
            name: "source",
            kind: "getter",
            isStatic: false,
            display: "source",
            typed: `source: ${u.doc.form.name}`,
            description: `The ${u.doc.form.name} that raised it.`,
            returns: { kind: "class", name: u.doc.form.name },
          },
          ...e.params.map((p): LangMember => {
            const returns = paramClass(p.type);
            return {
              name: p.name,
              kind: "getter",
              isStatic: false,
              display: p.name,
              typed: `${p.name}: ${p.type}`,
              description: `The ${p.name} it carries.`,
              ...(returns ? { returns } : {}),
            };
          }),
        ],
        definition: {
          kind: "declaration",
          className: userControlEventClass(u.doc.form.name, e.name),
        },
        library: "Wrench object model",
      }),
    ),
  );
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

/** What every form's run class adds to the toolkit Form (prelude.ts's
 *  FORM_RUN_MEMBERS): Wrench's designer-bound members, until the control
 *  list is toolkit API. */
export function formRunMembers(): LangMember[] {
  const widgets: Type = { kind: "class", name: "List", args: [{ kind: "class", name: "Widget" }] };
  const member = (
    name: string,
    kind: "getter" | "setter" | "method",
    params: readonly string[],
    typed: string,
    description: string,
    returns?: Type,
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
      kind: "class",
      name: "Bool",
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
      { kind: "class", name: "Widget" },
    ),
    member(
      "add",
      "method",
      ["control", "container"],
      "add(control: Widget, container: Widget) → Widget",
      "Puts a control made at run time inside a container on the form (in its first slot: a SplitView's first pane, a TabbedPane's first tab).",
      { kind: "class", name: "Widget" },
    ),
    member(
      "add",
      "method",
      ["control", "container", "slot"],
      "add(control: Widget, container: Widget, slot: String) → Widget",
      'Puts a control made at run time in one slot of a container on the form: a SplitView\'s "a" or "b", a TabbedPane\'s tab.',
      { kind: "class", name: "Widget" },
    ),
    member(
      "remove",
      "method",
      ["control"],
      "remove(control: Widget)",
      "Takes a control off the form. It keeps its properties and blocks and can be added again.",
    ),
    {
      name: "live",
      kind: "method",
      isStatic: false,
      display: "live(fn)",
      typed: "live(of R)(fn as Fn() as R) as Computed(of R)",
      description:
        'A live formula: a Computed worked out from what the block reads, and again whenever that changes. A property given one follows it: status.text = live { "%(left.value) left" }.',
      params: [
        { name: "fn", type: { kind: "fn", params: [], returns: { kind: "param", name: "R" } } },
      ],
      typeParams: [{ name: "R" }],
      returns: { kind: "class", name: "Computed", args: [{ kind: "param", name: "R" }] },
    },
  ];
}

/** A Wrench project's LanguageProvider, over its current state (read on
 *  every query). */
export interface WrenchProviderOptions {
  /** The service built over this provider, once it exists: the formula
   *  rules (F16 § 11.2) ask it for a formula's type. */
  readonly service?: () => WrenLanguageService | null;
  /** A formula being edited in the popover: its unit with the draft text
   *  (replacing the stored one, or new for a row not yet bound). */
  readonly draft?: () => { readonly id: string; readonly source: string } | null;
}

export function wrenchLanguageProvider(
  project: () => ProjectDoc,
  libraries: () => ResolvedLibraries | null = () => null,
  options: WrenchProviderOptions = {},
): LanguageProvider {
  // A control's hover: its class's description. The library UserControls
  // (F15.5) are control types like the project's own.
  const libraryControls = () => libraryControlsOf(libraries());
  const types = () => projectControls(project(), libraryControls());
  /** Every UserControl a form can place: the project's, then its
   *  libraries' (registryUserControls). */
  const userControls = () => registryUserControls(project(), libraryControls());
  const controlDescription = (type: string, _name: string) => types().type(type).desc.description;
  /** `item` and `index` for a formula unit under a Repeater: the item typed
   *  from the Repeater's Items — its Type row when the formula names a tray
   *  item, else what the service makes of the formula (a Signal or Computed
   *  of a List gives its element). */
  const rowGlobals = (unit: string): LangGlobal[] => {
    const ref = parseFormulaUnit(unit);
    const form = formulaForm(project(), unit);
    if (!ref || !form) return [];
    const columnFormula = ref.key.startsWith("column:");
    const table = columnFormula
      ? form.doc.controls.find((c) => c.id === ref.objectId && c.type === "DataTable")
      : undefined;
    const repeater = table?.id ?? templateMap(form.doc.controls).get(ref.objectId);
    if (repeater === undefined) return [];
    const text = repeaterItemType(form.doc, repeater);
    let item: Type = (text && parseTypeText(text)) || { kind: "any" };
    if (item.kind === "any") {
      const items = options
        .service?.()
        ?.expressionType(
          formulaUnitId({ formId: form.id, objectId: repeater, key: REPEATER_ITEMS_KEY }),
        );
      const held =
        items?.kind === "class" && (items.name === "Signal" || items.name === "Computed")
          ? items.args?.[0]
          : items;
      if (held?.kind === "class" && held.name === "List" && held.args?.[0]) item = held.args[0];
      // A Store or a Query over one holds its record class.
      if (
        held?.kind === "class" &&
        (held.name === "Store" || held.name === "Query") &&
        held.args?.[0]
      )
        item = held.args[0];
    }
    const name = form.doc.controls.find((c) => c.id === repeater)?.name ?? repeater;
    return [
      {
        name: ROW_ITEM,
        kind: "variable",
        type: item,
        detail: printType(item),
        description: `The item this row of ${name} stands for.`,
      },
      {
        name: ROW_INDEX,
        kind: "variable",
        type: { kind: "class", name: "Num" },
        detail: "Num",
        description: `The row's place in ${name}'s items, from 0.`,
      },
    ];
  };
  return {
    units(): SourceUnit[] {
      const p = project();
      // Every Properties formula is a unit (F16 § 11.1); the one being
      // edited reads its draft text.
      const draft = options.draft?.() ?? null;
      let formulas = formulaUnits(p);
      if (draft) {
        const stored = formulas.find((u) => u.id === draft.id);
        formulas = stored
          ? formulas.map((u) => (u === stored ? { ...u, source: draft.source } : u))
          : [
              ...formulas,
              {
                id: draft.id,
                source: draft.source,
                label: formulaLabel(p, draft.id),
                scratch: true,
                formula: true,
              },
            ];
      }
      return [
        ...p.forms.map((f) => ({ id: f.id, source: f.doc.code, label: f.doc.form.name })),
        ...p.modules.map((m) => ({ id: m.id, source: m.code, label: m.name })),
        // Ordinary units, not scratch: references, rename and Problems reach
        // test files. A class one declares is visible to the program's units
        // here, though it never compiles with them.
        ...p.tests.map((t) => ({ id: t.id, source: t.code, label: t.name })),
        ...p.userControls.map((u) => ({ id: u.id, source: u.doc.code, label: u.doc.form.name })),
        ...libraryUnits(libraries()),
        ...formulas,
      ];
    },
    // A formula runs in its form's scope: bare `left`, `todos`, `status`
    // resolve to the base class's getters, as inside a handler.
    receiver: (unit) => formulaForm(project(), unit)?.doc.form.name ?? null,
    classes: () => {
      const units = userControls();
      return [
        formsClass(project()),
        ...(project().project.app.kind === "terminal" ? [terminalClass()] : []),
        ...(units.length ? [userControlClass()] : []),
        ...userControlEventClasses(units),
        ...recordLangClasses(project().records),
      ];
    },
    // A form's controls, commands and popups are members of its class (the run
    // class's getters), so `this.names`, bare `names` inside the form and
    // `Forms.Book.names` resolve through the form — and only that form's.
    // A UserControl's controls are members of its class the same way; they
    // are private to it (F15 Decision 6): no other class reaches them.
    classMembers(className): LangMember[] {
      const form = [...project().forms, ...userControls()].find(
        (f) => f.doc.form.name === className,
      );
      if (!form) return [];
      // A library's UserControl is designed in its own project: its
      // controls have no designer here to go to.
      const inLibrary = parseLibraryUnit(form.id) !== null;
      const controlDefinition = (id: string) =>
        inLibrary
          ? {}
          : { definition: { kind: "provider" as const, ref: controlRef(form.id, id) } };
      // A UserControl's controls are its own (F15 Decision 6): only its
      // class's code reaches them; a form reaches it through what it exposes.
      const own = form.doc.form.userControl ? { private: true as const } : {};
      return [
        ...(form.doc.form.userControl ? [] : formRunMembers()),
        // The component tray (F16 § 4): each item a getter typed by its kind.
        ...(form.doc.tray ?? []).map((t): LangMember => {
          const of: Type = (t.type && parseTypeText(t.type)) || { kind: "any" };
          const type: Type =
            t.kind === "Signal"
              ? { kind: "class", name: "Signal", args: [of] }
              : t.kind === "Computed"
                ? { kind: "class", name: "Computed", args: [of] }
                : t.kind === "Store"
                  ? {
                      kind: "class",
                      name: "Store",
                      args: [(t.of && parseTypeText(t.of)) || { kind: "any" }],
                    }
                  : { kind: "class", name: t.kind };
          return {
            name: t.name,
            kind: "getter",
            isStatic: false,
            display: t.name,
            typed: `${t.name}: ${t.kind}`,
            description: `${t.kind} in ${form.doc.form.name}'s component tray${t.type ? ` (${t.type})` : ""}.`,
            returns: type,
            ...own,
            ...controlDefinition(t.id),
          };
        }),
        ...form.doc.controls.map((c): LangMember => {
          const type = controlShape(c.type).label;
          return {
            name: c.name,
            kind: "getter",
            isStatic: false,
            display: c.name,
            typed: `${c.name}: ${type}`,
            description: controlDescription(c.type, c.name),
            returns: { kind: "class", name: type },
            ...controlDefinition(c.id),
            ...own,
          };
        }),
        // A command is a Command, a popup a Menu to open (popupMenu).
        ...commandObjects(form.doc.commands).map(
          (m): LangMember => ({
            name: m.name,
            kind: "getter",
            isStatic: false,
            display: m.name,
            typed: `${m.name}: Command`,
            description: COMMAND_DESCRIPTION,
            returns: { kind: "class", name: "Command" },
            ...controlDefinition(m.id),
            ...own,
          }),
        ),
        ...popupObjects(form.doc.popups).map(
          (p): LangMember => ({
            name: p.name,
            kind: "getter",
            isStatic: false,
            display: p.name,
            typed: `${p.name}: Menu`,
            description: MENU_DESCRIPTION,
            returns: { kind: "class", name: "Menu" },
            ...controlDefinition(p.id),
            ...own,
          }),
        ),
        // A UserControl's forwarded properties (F15.3), typed by the row of
        // the control property they forward.
        ...(form.doc.form.exposed ?? []).flatMap((e): LangMember[] => {
          const target = forwardedTarget(types(), form.doc, e);
          if (!target) return [];
          const returns = rowClass(target.spec.kind);
          const about = `${target.control.name}.${target.spec.label}, forwarded: ${target.spec.description}`;
          const ref = controlDefinition(target.control.id);
          return [
            {
              name: e.name,
              kind: "getter",
              isStatic: false,
              display: e.name,
              typed: `${e.name}: ${returns?.kind === "class" ? returns.name : "any"}`,
              description: about,
              ...(returns ? { returns } : {}),
              ...ref,
            },
            {
              name: e.name,
              kind: "setter",
              isStatic: false,
              display: `${e.name}=(value)`,
              typed: `${e.name}=(value)`,
              description: about,
              params: [{ name: "value" }],
              ...ref,
            },
          ];
        }),
      ];
    },
    globals(unit): LangGlobal[] {
      return [
        ...(project().project.app.kind === "terminal"
          ? [
              {
                name: "Terminal",
                kind: "class" as const,
                type: { kind: "class" as const, name: "Terminal", static: true as const },
                detail: "Terminal",
                description: "The attached terminal's input and output.",
              },
            ]
          : []),
        {
          name: "Forms",
          kind: "class",
          type: { kind: "class", name: "Forms", static: true },
          detail: "Forms",
          description:
            "Every form of the project by name: Forms.Detail.show(), Forms.Detail.button1.",
        },
        // A formula on a Repeater's template control (F16 § 6.3) also sees
        // the row's item and index.
        ...rowGlobals(unit),
      ];
    },
    handlers(unit): LangHandler[] {
      const form = designed(project()).find((f) => f.id === unit);
      if (!form) return [];
      return eventObjects(types(), form.doc).flatMap((o) =>
        o.events.map(
          (event): LangHandler => ({
            object: o.name,
            ...(o.own ? { own: true } : {}),
            event,
            method: o.wired[event] ?? null,
            sample: o.samples[event] ?? null,
            ...(o.extra ? { extra: o.extra } : {}),
            description: `${o.own ? form.doc.form.name : o.name}'s ${event} event.`,
          }),
        ),
      );
    },
    checkRename: (symbol, name) => wrenchRenameRule(project(), symbol, name),
    // A new handler goes in the form's class; a module has none.
    handlerClass: (unit) => designed(project()).find((f) => f.id === unit)?.doc.form.name ?? null,
    classRole(className) {
      const p = project();
      if (p.forms.some((f) => f.doc.form.name === className)) return "form";
      if (userControls().some((u) => u.doc.form.name === className)) return "usercontrol";
      return p.modules.some((m) => m.name === className) ? "module" : null;
    },
    // Wrench's own rules: a verb the project declares that nothing answers,
    // and a problem with an import. (The service checks the wiring:
    // missing-handler, handler-mismatch.)
    diagnostics: (unit) => [
      ...unansweredVerbs(project(), unit),
      ...unansweredExports(project(), unit),
      ...libraryImportProblems(project(), libraries(), unit),
      ...unknownControlTypes(project(), unit, types()),
      ...userControlProblems(project(), unit, types()),
      ...formulaProblems(project(), unit, types(), options.service?.() ?? null),
    ],
  };
}

/** The label of a formula unit that is not stored yet (a draft). */
function formulaLabel(project: ProjectDoc, unit: string): string {
  const ref = parseFormulaUnit(unit);
  const form = formulaForm(project, unit);
  if (!ref || !form) return "Formula";
  const object =
    form.doc.controls.find((c) => c.id === ref.objectId) ??
    form.doc.tray?.find((t) => t.id === ref.objectId);
  return `${form.doc.form.name} ▸ ${object?.name ?? ref.objectId}.${ref.key}`;
}

/** The row's type as a Properties row declares it (F16 § 11.2): what the
 *  widget's setter takes, from the designer row's kind. Null when the row's
 *  shape says nothing certain (a colour, a font, a path). */
export function rowType(types: ControlRegistry, control: ControlSpec, key: string): Type | null {
  const spec = types.has(control.type)
    ? types.type(control.type).props.find((p) => p.key === key)
    : undefined;
  switch (spec?.kind) {
    case "text":
    case "multiline":
      return { kind: "class", name: "String" };
    case "number":
      return { kind: "class", name: "Num" };
    case "boolean":
      return { kind: "class", name: "Bool" };
    case "enum":
      return spec.options.length
        ? { kind: "union", of: spec.options.map((o) => ({ kind: "literal", value: o.value })) }
        : null;
    default:
      return null;
  }
}

/** What a certain type fits of a row's: a class by name, a literal by its
 *  class, a cell or computed by what it holds; a union by any member. */
export function fitsRow(type: Type, row: Type): boolean {
  if (type.kind === "any" || row.kind === "any") return true;
  if (type.kind === "class" && (type.name === "Signal" || type.name === "Computed"))
    return type.args?.[0] ? fitsRow(type.args[0], row) : true;
  if (type.kind === "union") return type.of.every((t) => fitsRow(t, row));
  if (row.kind === "union") return row.of.some((r) => fitsRow(type, r));
  if (row.kind === "literal")
    return type.kind === "literal" ? type.value === row.value : classOf(type) === classOf(row);
  if (row.kind === "class") {
    const name = classOf(type);
    return name === null || name === row.name;
  }
  return true;
}

function classOf(type: Type): string | null {
  if (type.kind === "class") return type.name;
  if (type.kind === "literal") return typeof type.value === "number" ? "Num" : "String";
  return null;
}

/** The whole-formula rules of a formula unit (F16 § 11.2): a static cycle
 *  through the form's formulas, `↔` on a formula that is not a cell, and a
 *  certain type that does not fit the row. The service's own rules (an
 *  unknown member, a wrong arity) run on the unit like any other's. */
export function formulaProblems(
  project: ProjectDoc,
  unit: string,
  types: ControlRegistry,
  service: WrenLanguageService | null,
): LangDiagnostic[] {
  const ref = parseFormulaUnit(unit);
  const form = formulaForm(project, unit);
  if (!ref || !form) return [];
  const table = form.doc.controls.find((c) => c.id === ref.objectId)?.table;
  const [, columnId, columnField] = /^column:([^:]+):(cell|sort)$/.exec(ref.key) ?? [];
  const column = columnId ? table?.columns.find((c) => c.id === columnId) : undefined;
  const source =
    (columnField === "cell" ? column?.cell : columnField === "sort" ? column?.sort : undefined) ??
    form.doc.controls.find((c) => c.id === ref.objectId)?.binds?.[ref.key]?.formula ??
    form.doc.tray?.find((t) => t.id === ref.objectId)?.[
      ref.key === "value" ? "value" : "formula"
    ] ??
    "";
  const whole = (
    code: LangDiagnostic["code"],
    severity: LangDiagnostic["severity"],
    message: string,
  ): LangDiagnostic => ({
    unit,
    start: 0,
    end: source.length,
    line: 1,
    col: 1,
    endCol: source.length + 1,
    severity,
    code,
    message,
  });
  const out: LangDiagnostic[] = [];
  for (const cycle of bindingCycles(form.id, form.doc))
    if (cycle.units.includes(unit))
      out.push(
        whole(
          "binding-cycle",
          "error",
          `A cycle: ${cycle.path}. One of these must not read the others.`,
        ),
      );
  const control = form.doc.controls.find((c) => c.id === ref.objectId);
  const bind = control?.binds?.[ref.key];
  const type = service?.expressionType(unit) ?? null;
  if (bind?.twoWay && type && !(type.kind === "class" && type.name === "Signal"))
    out.push(
      whole(
        "not-linkable",
        "error",
        `${printType(type)} cannot be written back; link a cell (a tray Signal, a record field).`,
      ),
    );
  if (control && type) {
    const row = rowType(types, control, ref.key);
    if (row && !fitsRow(type, row))
      out.push(
        whole(
          "formula-type",
          "warning",
          `${printType(type)} where the row takes ${printType(row)}.`,
        ),
      );
  }
  return out;
}

/** The project's declared verbs (Project Properties ▸ Scripting) that no
 *  `Verbs` static method answers, marked on unit `unit` if it is where they
 *  belong: the `class Verbs` line, or — with no Verbs class anywhere — the
 *  startup form's (or first module's) class line. */
export function unansweredVerbs(project: ProjectDoc, unit: string): LangDiagnostic[] {
  return unansweredStatics(
    project,
    unit,
    "Verbs",
    project.project.app.verbs.map((v) => v.name),
    () => true,
    (name) => ({
      code: "unanswered-verb",
      message: `The app declares the verb ${name}, but nothing answers it: add \`static ${name}(args)\` to class Verbs.`,
    }),
  );
}

/** A document app's Export formats (Project Properties ▸ Document) that
 *  need the program's `Exports.<format>(value)` and have none. */
export function unansweredExports(project: ProjectDoc, unit: string): LangDiagnostic[] {
  const doc = project.project.app.document;
  if (!doc) return [];
  return unansweredStatics(
    project,
    unit,
    "Exports",
    [...doc.exports],
    (format, answered) => exportNeedsMethod(doc.content, format, answered),
    (name) => ({
      code: "unanswered-export",
      message: `The document exports ${name}, but nothing answers it: add \`static ${name}(value)\` to class Exports, returning the file's text.`,
    }),
  );
}

/** Names a class's static methods must answer and do not, marked on `unit`
 *  if it is where they belong: the class's line, or — with no such class
 *  anywhere — the startup form's (or first module's) class line. */
function unansweredStatics(
  project: ProjectDoc,
  unit: string,
  className: string,
  names: readonly string[],
  needs: (name: string, answered: ReadonlySet<string>) => boolean,
  say: (name: string) => { code: LangDiagnostic["code"]; message: string },
): LangDiagnostic[] {
  if (!names.length) return [];
  const units = [
    ...project.forms.map((f) => ({ id: f.id, code: f.doc.code, name: f.doc.form.name })),
    ...project.modules.map((m) => ({ id: m.id, code: m.code, name: m.name })),
    ...project.userControls.map((u) => ({ id: u.id, code: u.doc.code, name: u.doc.form.name })),
  ];
  const answered = new Set(verbMethods(units, className).keys());
  const missing = names.filter((n) => !answered.has(n) && needs(n, answered));
  if (!missing.length) return [];
  const home =
    units.find((u) => findClass(outline(u.code), className)) ??
    units.find((u) => u.id === project.project.startup) ??
    units[0];
  if (!home || home.id !== unit) return [];
  const cls = findClass(outline(home.code), className) ?? findClass(outline(home.code), home.name);
  const at = cls ? home.code.indexOf(cls.name, cls.start) : 0;
  const lineStart = home.code.lastIndexOf("\n", at - 1) + 1;
  const line = home.code.slice(0, at).split("\n").length;
  const col = at - lineStart + 1;
  const width = cls ? cls.name.length : 1;
  return missing.map(
    (name): LangDiagnostic => ({
      unit,
      start: at,
      end: at + width,
      line,
      col,
      endCol: col + width,
      severity: "warning",
      ...say(name),
    }),
  );
}

/** A form's controls whose type the project cannot provide (F15.1): marked
 *  on the form class's name in its code. The designer draws each as a
 *  placeholder, and Start refuses to build it. */
export function unknownControlTypes(
  project: ProjectDoc,
  unit: string,
  types: ControlRegistry = projectControls(project),
): LangDiagnostic[] {
  const form = designed(project).find((f) => f.id === unit);
  if (!form) return [];
  const missing = form.doc.controls.filter((c) => !types.has(c.type));
  if (!missing.length) return [];
  const code = form.doc.code;
  const cls = findClass(outline(code), form.doc.form.name);
  const at = cls ? code.indexOf(cls.name, cls.start) : 0;
  const lineStart = code.lastIndexOf("\n", at - 1) + 1;
  const line = code.slice(0, at).split("\n").length;
  const col = at - lineStart + 1;
  const width = cls ? cls.name.length : 1;
  return missing.map(
    (c): LangDiagnostic => ({
      unit,
      start: at,
      end: at + width,
      line,
      col,
      endCol: col + width,
      severity: "error",
      code: "unknown-control-type",
      message: `${c.name} is a ${c.type}, which no UserControl or imported library of this project provides.`,
    }),
  );
}

/** A UserControl's own problems (F15.3), marked on its class's name: a
 *  getter/setter pair a form cannot set (no usable annotation — a hint) and
 *  a forwarded property whose control or property is gone. */
export function userControlProblems(
  project: ProjectDoc,
  unit: string,
  types: ControlRegistry = projectControls(project),
): LangDiagnostic[] {
  const u = project.userControls.find((x) => x.id === unit);
  if (!u) return [];
  const doc = u.doc;
  const code = doc.code;
  const cls = findClass(outline(code), doc.form.name);
  const at = cls ? code.indexOf(cls.name, cls.start) : 0;
  const lineStart = code.lastIndexOf("\n", at - 1) + 1;
  const line = code.slice(0, at).split("\n").length;
  const col = at - lineStart + 1;
  const width = cls ? cls.name.length : 1;
  const mark = (
    code: LangDiagnostic["code"],
    severity: LangDiagnostic["severity"],
    message: string,
  ): LangDiagnostic => ({
    unit,
    start: at,
    end: at + width,
    line,
    col,
    endCol: col + width,
    severity,
    code,
    message,
  });
  return [
    ...codeProperties(doc).unannotated.map((name) =>
      mark(
        "unannotated-property",
        "info",
        `${name} has a getter and a setter, but its setter's parameter has no type a form can set: write ${name}=(value as String) (or Num, Bool, Color, Font, "a" or "b") to give it a Properties row.`,
      ),
    ),
    ...(doc.form.exposed ?? [])
      .filter((e) => !forwardedTarget(types, doc, e))
      .map((e) =>
        mark(
          "dangling-forward",
          "warning",
          `${e.name} forwards to a control or property ${doc.form.name} no longer has: fix or remove it in the UserControl's Exposed list.`,
        ),
      ),
  ];
}
