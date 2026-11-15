import { defined } from "../invariants.ts";
import { FORM_RUN_MEMBERS } from "./form-members.ts";
export { FORM_MEMBER_NAMES, PRELUDE_CLASS_NAMES } from "./form-members.ts";
export { wrenLiteral, wrenString };
// Wrench run-time object model — pure Wren source generation, bun-tested as
// strings and executed against the real VM. No DOM/VFS at load.
//
// What the program sees is described once, as binding descriptors
// (model/*.ts): the Event family. A control, command or popup is not described
// here: it is its toolkit widget, Command or Menu, a generated class (`import
// "gui/toolkit" for Button, Menu`). A form BUILDS its own: its controls class
// (control-source.ts, `Form1__Build_`) makes every designed control with its
// generated constructor and fluent setters when the form loads, and its
// commands_() its Commands and Menus. `emitWren` turns the descriptors into
// Wren; runtime.ts and test-run.ts answer their host members through the
// generated dispatcher; completion and Help read the same descriptors (Help's
// API Reference). What is left here is the glue no descriptor describes: the
// project's forms, and every control, command and popup the designer drew.
//
// The prelude is LIBRARY code (createVM's `library` option): it compiles with
// the stdlib bootstrap, so a failure inside a generated setter is attributed
// to the library, never to a line of the user's code. It declares:
//
//   the descriptors' classes   emitted by sdk/wren/bindings/emit-wren.ts
//   class WrenchHost_          form entry posts and event wiring
//   class WrenchForms_         each form's default copy, run ids, the
//                              designer's controls, commands and popups, and
//                              Wrench's lifecycle around each form's toolkit
//                              Form (its Load / Unload blocks, the close box)
//   class WrenchChrome_        each form's frame, size and switches
//   class WrenchPlace_         what a form's build_ made, and this.add/remove
//   class <Form>__Build_       each form's and UserControl's controls class
//   class Forms                one static getter per form: `Forms.Detail`
//
// Every form IS its toolkit Form (gui/form), made on its first use with the
// generated late constructor, and a control, command or popup is the
// widget, Command or Menu its Wren made, so a ref the host sends back (an
// event's source, a Menu's items) is the same object code holds. A closed
// form is done, as a toolkit Form is: `Forms.X` is then a fresh copy whose
// Load runs again.
//
// A project is ONE Wren module (the VM's shim has no module loader), but
// controls, commands and popups belong to their form (M2): each is a GETTER on the
// form's base class (`button1 { WrenchForms_.own_(this, "c_9f2") }`, what its
// build_ made).
// Inside a method Wren compiles a lowercase bare name to a send to `this`,
// so the form's own code says `button1.text`; anything else says
// `Forms.Main.button1`. Two forms may each have a `button1`.
// Statics are not inherited, so a user's `Detail.show()` cannot exist and
// `Forms.Detail` is the form.
// Constructors are not inherited, so each form class is instantiated through
// a subclass the boot source declares after the user's text: the text itself
// runs unmodified and keeps its real line numbers. That subclass also carries
// `raise_`, the one Wren-side dispatcher by method name.
//
// Events (M1): every handler gets ONE argument, the event's sample value
// (`e.source`, the object it happened to, and for key and mouse events
// `e.key`, `e.button`, `e.x`, the modifiers and `e.preventDefault()`); a
// handler that declares no parameter just ignores it. An event runs the
// method the project file wires it to (Properties ▸ Events; nothing when
// none is) and then a block code gave with `b.onClick {|e| … }`: both, in
// that order. The
// host decides which exist; the prelude only calls them. Events come from the
// user only: code setting a property raises nothing.
//
// `this` is the form inside its own code; there is no `Me`. The host tracks
// form entry and the running block for timers and dialog parent windows.
//
// Dialogs: showDialog(arg) is the toolkit Form's: it loads the form (its
// Load, e.arg), shows it as a sheet on the form that asked and waits inside
// the calling handler on its parked host call. While it waits the bindings
// answer it early with ordinary event blocks, as for any parked host call.
// It returns when the dialog closes — with what it passed to close(result),
// or null when the user closed its window.

import type { WindowFrameFlags } from "../../gui/internal/widgets/window-frame-preview.ts";
import { eventOf } from "../bindings/define.ts";
import type { DesignRow } from "../bindings/designer.ts";
import { DESIGNER_CONTROLS } from "../generated/designer/index.ts";
import { Command as CommandDesc } from "../generated/gui/commands/Command.ts";
import { Form as FormDesc } from "../generated/gui/form/Form.ts";
import { FORM_OBJECT, findClass, outline, tokenize, type EventObject } from "./code-model.ts";
import { commandChildren, tidySeparators } from "./command-tree.ts";
import {
  COLOR_CLASS,
  FONT_CLASS,
  buildClassName,
  buildClassSource,
  controlImports,
  rowBuilderName,
  widgetClass,
} from "./control-source.ts";
import { codeProperties } from "./controls/code-properties.ts";
import type { ControlRegistry } from "./controls/registry.ts";
import { builtinControlType } from "./controls/registry.ts";
import type { EventSpec, PropValue } from "./controls/types.ts";
import { staticTableRows, type DataTableSpec } from "./datatable-model.ts";
import { formFrameFlags } from "./form-chrome.ts";
import type {
  CommandSpec,
  ControlSpec,
  FormDoc,
  FormToolbarSpec,
  PopupSpec,
  RaisedEvent,
} from "./form-model.ts";
import { propertyAt } from "../../std/record.ts";
import { recordSource, type RecordUnit } from "./record-model.ts";
import {
  REPEATER_GHOST_ROWS,
  REPEATER_ITEMS_KEY,
  REPEATER_SELECTED_KEY,
  REPEATER_TYPE,
  ROW_INDEX,
  ROW_ITEM,
  repeaterItemType,
  templateMap,
} from "./repeater-model.ts";
import { trayKind, trayMakerSource, type TrayItemSpec } from "./tray-model.ts";
import { wrenLiteral, wrenString } from "./wren-literal.ts";

/** A control as the prelude needs it. */
export interface PreludeControl {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  /** Its container (a Repeater's template controls are the ones under a
   *  Repeater, F16 § 6); absent: the form. */
  readonly parent?: string;
  /** Its bound rows (F16 § 5); absent: none. */
  readonly binds?: Readonly<Record<string, { readonly formula: string; readonly twoWay?: true }>>;
  readonly table?: DataTableSpec;
  readonly handlers?: Readonly<Record<string, string>>;
  /** Where it is, how big, its Tab place, its slot, its stored values and
   *  its state looks (what its form's build_ makes it from); absent: the
   *  form's top-left, its type's size, nothing stored (test fixtures). */
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
  readonly height?: number;
  readonly tabIndex?: number;
  readonly slot?: string;
  readonly props?: ControlSpec["props"];
  readonly states?: ControlSpec["states"];
}

/** A control as its form's build_ makes it: the stored fields a fixture
 *  leaves out filled in. */
function controlSpecOf(c: PreludeControl, index: number): ControlSpec {
  const size = builtinControlType(c.type)?.defaultSize ?? { width: 100, height: 24 };
  return {
    id: c.id,
    type: c.type,
    name: c.name,
    x: c.x ?? 0,
    y: c.y ?? 0,
    width: c.width ?? size.width,
    height: c.height ?? size.height,
    tabIndex: c.tabIndex ?? index,
    ...(c.parent !== undefined ? { parent: c.parent } : {}),
    ...(c.slot !== undefined ? { slot: c.slot } : {}),
    props: c.props ?? {},
    ...(c.states ? { states: c.states } : {}),
  };
}

/** A form's or UserControl's controls class (control-source.ts), from the
 *  prelude form. */
export function buildSourceOf(f: PreludeForm, kind: "form" | "part"): string {
  return buildClassSource({
    name: f.name,
    kind,
    controls: f.controls.map(controlSpecOf),
    frame: { width: f.frame?.width ?? 400, height: f.frame?.height ?? 300 },
    backColor: f.frame?.backColor ?? null,
  });
}

/** A stored value as its row's kind takes it: a colour's or font's text
 *  parsed, a list's lines split (other values as they are). */
function parsed(kind: string, expr: string): string {
  if (kind === "color")
    return `(${expr} is String && ${expr} != "" ? ${COLOR_CLASS}.parse(${expr}) : ${expr})`;
  if (kind === "font")
    return `(${expr} is String && ${expr} != "" ? ${FONT_CLASS}.parse(${expr}) : ${expr})`;
  if (kind === "list")
    return `(${expr} is String ? (${expr} == "" ? [] : ${expr}.split("\\n")) : ${expr})`;
  return expr;
}

/** A Box's Visible, Enabled and Tag rows: what a UserControl's surface
 *  takes from the form that places it. */
const SURFACE_ROWS = (() => {
  const box = defined(
    DESIGNER_CONTROLS.find((d) => d.widget === "Box"),
    'DESIGNER_CONTROLS.find((d) => d.widget === "Box") must exist',
  );
  return ["visible", "enabled", "tag"].map((key) => {
    const row = box.rows.find((r) => r.key === key);
    if (!row) throw new Error(`Box has no ${key} row.`);
    return { key, setter: row.setter, reader: row.reader };
  });
})();

/** A UserControl's forwarded properties (F15.3): each reads and writes its
 *  control's row, through the row's generated setter and reader. */
function forwardedLines(u: {
  readonly controls?: readonly PreludeControl[];
  readonly surface: PreludeSurface;
}): string[] {
  return (u.surface.targets ?? []).flatMap((t) => {
    const control = (u.controls ?? []).find((c) => c.id === t.control);
    const design = control ? DESIGNER_CONTROLS.find((d) => d.widget === control.type) : undefined;
    const row = design?.rows.find((r) => r.key === t.prop);
    const missing = wrenString(`${t.name} is not a property any more: its control or row is gone.`);
    if (!row)
      return [
        `  ${t.name} { Fiber.abort(${missing}) }`,
        `  ${t.name}=(value) { Fiber.abort(${missing}) }`,
      ];
    const target = `_made["c"][${wrenString(t.control)}]`;
    return [
      `  ${t.name} { ${target}.${row.reader}() }`,
      `  ${t.name}=(value) {`,
      `    ${target}.${row.setter}(${parsed(row.kind, "value")})`,
      "    return value",
      "  }",
    ];
  });
}

/** A container code made (`SplitView.new()`), as this.add sees it: its
 *  slots — the ones its constructor made, kept in its fields (`paneA`),
 *  the ones a setter takes (made here), and a keyed one's maker (a
 *  TabbedPane's `pane(name, box)`) — from each Toolbox type's designer
 *  metadata, the same slots a designed one has. */
function containerSlotsSource(): string {
  const box = `${widgetClass("Box")}.new().relative().overflow("hidden")`;
  const cases = DESIGNER_CONTROLS.filter((d) => d.container && d.slots.length).map((d) => {
    const named: string[] = [];
    const made: string[] = [];
    let keyed = "null";
    for (const s of d.slots) {
      const via = s.via;
      if (via.kind === "constructor") named.push(`${wrenString(s.name)}: c.${via.param}`);
      else if (via.kind === "setter") {
        made.push(
          `      var ${s.name}Box = ${box}.widthSizing("fill").heightSizing("fill")`,
          `      c.${via.member}(${s.name}Box)`,
        );
        named.push(`${wrenString(s.name)}: ${s.name}Box`);
      } else {
        const args: string[] = [];
        args[via.keyIndex] = "name";
        args[via.widgetIndex] = "box";
        keyed = `Fn.new {|name|\n        var box = ${box}.grow().minW(0).minH(0)\n        c.${via.member}(${args.join(", ")})\n        return box\n      }`;
      }
    }
    return [
      `    if (c.type.name == ${wrenString(d.widget)}) {`,
      ...made,
      `      return [c, {${named.join(", ")}}, ${keyed}, ${wrenLiteral(d.slots.filter((x) => x.via.kind !== "keyed").map((x) => x.name))}]`,
      "    }",
    ].join("\n");
  });
  return [
    "class WrenchContainers_ {",
    "  static is_(c) {",
    `    if (__names == null) __names = ${wrenLiteral(
      Object.fromEntries(DESIGNER_CONTROLS.filter((d) => d.container).map((d) => [d.widget, true])),
    )}`,
    "    return __names.containsKey(c.type.name)",
    "  }",
    "  static slots_(c) {",
    ...cases,
    "    return null",
    "  }",
    "}",
  ].join("\n");
}

/** Each Toolbox type's default size, by its class: what a control code
 *  adds with none of its own is given (WrenchPlace_.add_). */
function controlSizesSource(): string {
  const sizes = Object.fromEntries(
    DESIGNER_CONTROLS.filter((d) => !d.tray).map((d) => [d.widget, [d.size.width, d.size.height]]),
  );
  return [
    "class WrenchControlSizes_ {",
    "  static of_(control) {",
    `    if (__sizes == null) __sizes = ${wrenLiteral(sizes)}`,
    "    var size = __sizes[control.type.name]",
    "    return size == null ? [100, 24] : size",
    "  }",
    "}",
  ].join("\n");
}

/** The imports the controls classes of `forms` need (control-source.ts). */
export function buildImports(forms: readonly PreludeForm[]): string[] {
  return controlImports(new Set(forms.flatMap((f) => f.controls.map((c) => c.type))));
}

/** One binding as the form's base class makes it in `bindings_()`. */
export interface BootBinding {
  /** The control's id and the bound row's key (what the designer knows it by). */
  readonly id: string;
  readonly key: string;
  /** The control's name (a getter on the form). */
  readonly control: string;
  /** The widget's setter (`text`) and the row's label for errors (`status.Text`). */
  readonly setter: string;
  readonly label: string;
  readonly formula: string;
  readonly twoWay: boolean;
  /** The row's default: what the property shows while the formula's chain
   *  passes through null (F16 § 5.3), or a two-way row has no cell. */
  readonly default: PropValue;
}

/** A form's bindings, from its controls' `binds`: a row whose widget has a
 *  setter of that name (a UserControl's rows, which have none here, are
 *  left out — the designer reports them). */
export function formBindings(controls: readonly PreludeControl[]): BootBinding[] {
  // A Repeater's template controls bind per row (formRepeaters), not here.
  const under = templateMap(controls);
  return bindingsOf(
    controls.filter((c) => !under.has(c.id)),
    (c) => c.name,
  );
}

/** A form's commands' bound rows: `enabled`, `checked`, `text` (the
 *  command's `label`) and `icon`, one way. While the formula gives null the
 *  row shows the command's own designed value. */
export function commandBindings(commands: readonly CommandSpec[]): BootBinding[] {
  const out: BootBinding[] = [];
  for (const c of commands) {
    for (const [key, bind] of Object.entries(c.binds ?? {})) {
      const setter = key === "text" ? "label" : key;
      const fallback: PropValue =
        key === "enabled"
          ? c.enabled
          : key === "checked"
            ? c.checked
            : key === "text"
              ? c.text
              : c.icon;
      out.push({
        id: c.id,
        key,
        control: c.name,
        setter,
        label: `${c.name}.${key.slice(0, 1).toUpperCase()}${key.slice(1)}`,
        formula: bind.formula,
        twoWay: false,
        default: fallback,
      });
    }
  }
  return out;
}

/** What a bound row shows while its formula gives null (F16 § 5.3): the
 *  row's declared default, else the empty value of its kind. */
function rowFallback(row: DesignRow): PropValue {
  if (row.default !== null && typeof row.default !== "object") return row.default;
  switch (row.kind) {
    case "text":
    case "multiline":
    case "dockLayout":
      return "";
    case "number":
      return 0;
    case "boolean":
      return false;
    case "enum":
      return row.options?.[0]?.value ?? null;
    default:
      return null;
  }
}

/** The bound rows of `controls`, labelled by `name(c)`: a row whose widget
 *  has a setter of that name (a UserControl's rows, which have none here,
 *  are left out — the designer reports them; a Repeater's own Items and
 *  Selected are not widget rows either: formRepeaters carries them). */
function bindingsOf(
  controls: readonly PreludeControl[],
  name: (c: PreludeControl) => string,
): BootBinding[] {
  const out: BootBinding[] = [];
  for (const c of controls) {
    const design = DESIGNER_CONTROLS.find((d) => d.widget === c.type);
    for (const [key, bind] of Object.entries(c.binds ?? {})) {
      const row = design?.rows.find((r) => r.key === key);
      if (!row?.setter) continue;
      out.push({
        id: c.id,
        key,
        control: name(c),
        setter: row.setter,
        label: `${name(c)}.${row.label}`,
        formula: bind.formula,
        twoWay: bind.twoWay === true,
        default: rowFallback(row),
      });
    }
  }
  return out;
}

/** One Repeater as the form's base class drives it (F16 § 6): its Items
 *  formula, its Selected cell, and the bound rows of its template controls
 *  (`rowBindings_` runs them once per row). */
export interface BootRepeater {
  /** The control's id (what the host knows the rows by) and its name (the form's getter). */
  readonly id: string;
  readonly name: string;
  /** The Items formula; null when unbound (no rows are ever built). */
  readonly items: string | null;
  /** The Selected formula (a cell, linked two ways); null when unbound. */
  readonly selected: string | null;
  /** The template controls' bound rows, `control` their names in the row. */
  readonly rows: readonly BootBinding[];
  /** A row's size along the list (its height; its width when the rows run
   *  across), from the template: what a row not yet built is taken to be. */
  readonly rowSize: number;
}

/** A form's Repeaters, from its controls. */
export function formRepeaters(controls: readonly PreludeControl[]): BootRepeater[] {
  const under = templateMap(controls);
  return controls
    .filter((c) => c.type === REPEATER_TYPE)
    .map((r) => ({
      id: r.id,
      name: r.name,
      items: r.binds?.[REPEATER_ITEMS_KEY]?.formula ?? null,
      selected: r.binds?.[REPEATER_SELECTED_KEY]?.formula ?? null,
      rows: bindingsOf(
        controls.filter((c) => under.get(c.id) === r.id),
        (c) => c.name,
      ).map((b) => ({ ...b, label: `${r.name}.${b.label}` })),
      rowSize: rowSizeOf(controls, r),
    }));
}

/** A Repeater's row size along its list: the template's extent (its
 *  direct controls' far edge), 24 when it has none. */
function rowSizeOf(controls: readonly PreludeControl[], repeater: PreludeControl): number {
  const across = repeater.props?.direction === "row";
  let size = 0;
  for (const c of controls)
    if (c.parent === repeater.id)
      size = Math.max(size, across ? (c.x ?? 0) + (c.width ?? 0) : (c.y ?? 0) + (c.height ?? 0));
  return size > 0 ? size : 24;
}

export interface BootDataTable {
  readonly id: string;
  readonly name: string;
  readonly spec: DataTableSpec;
  readonly items: string | null;
  readonly selected: string | null;
}

export function formDataTables(controls: readonly PreludeControl[]): BootDataTable[] {
  const under = templateMap(controls);
  return controls
    .filter((c) => c.type === "DataTable" && c.table && !under.has(c.id))
    .map((c) => ({
      id: c.id,
      name: c.name,
      spec: defined(c.table, "c.table must exist"),
      items: (c.binds && propertyAt(c.binds, "items"))?.formula ?? null,
      selected: (c.binds && propertyAt(c.binds, "selected"))?.formula ?? null,
    }));
}

/** A form as the prelude needs it: its id, class name, controls, and its
 *  commands (flat). */
export interface PreludeForm {
  readonly id: string;
  readonly name: string;
  readonly controls: readonly PreludeControl[];
  /** Absent: none (test fixtures). */
  readonly commands?: readonly CommandSpec[];
  /** The form's popup menus; absent: none. */
  readonly popups?: readonly PopupSpec[];
  /** Its toolbar slot's default arrangement and its title list; absent:
   *  none (a UserControl's, or test fixtures). */
  readonly toolbar?: FormToolbarSpec;
  readonly titleCommands?: readonly string[];
  /** The handlers its base class raises (formHandlers); absent: none. */
  readonly handlers?: readonly BootHandler[];
  readonly formWires?: Readonly<Record<string, string>>;
  /** A UserControl's own face (F15.3); absent for a form. */
  readonly surface?: PreludeSurface;
  /** The form's component tray (F16 § 4); absent: none. */
  readonly tray?: readonly TrayItemSpec[];
  /** Its designer size and BackColor (its controls' frame); absent: a
   *  400 × 300 form on the window colour (test fixtures). */
  readonly frame?: {
    readonly width: number;
    readonly height: number;
    readonly backColor: string | null;
  };
  /** A form's window (form-chrome.ts): its label, frame switches, AllowDrop
   *  and whether it remembers its position; absent: a plain resizable
   *  window labelled by its name (test fixtures). */
  readonly chrome?: {
    readonly label: string;
    readonly flags: WindowFrameFlags;
    readonly allowDrop: boolean;
    readonly remember: boolean;
  };
}

/** What a UserControl's base class adds for the form that places it: a
 *  getter/setter per forwarded property, the stored values of its code
 *  properties, and one event class per event it raises. */
export interface PreludeSurface {
  readonly forwarded: readonly string[];
  readonly codeProps: readonly string[];
  readonly raises: readonly RaisedEvent[];
  /** Each forwarded property's control and that control's row; absent:
   *  none (test fixtures). */
  readonly targets?: readonly {
    readonly name: string;
    readonly control: string;
    readonly prop: string;
  }[];
  /** Each code property's kind (a colour, a font: parsed from the form's
   *  stored text). */
  readonly codeKinds?: Readonly<Record<string, string>>;
  /** Its slots (F15.6): each one of its own containers. */
  readonly slots?: readonly { readonly name: string; readonly control: string }[];
}

/** A project's forms as the prelude needs them. */
export function preludeForms(forms: readonly { readonly id: string; readonly doc: FormDoc }[]) {
  return forms.map(
    (f): PreludeForm => ({
      id: f.id,
      name: f.doc.form.name,
      controls: f.doc.controls,
      commands: f.doc.commands,
      popups: f.doc.popups,
      toolbar: f.doc.toolbar,
      titleCommands: f.doc.titleCommands,
      handlers: formHandlers(f.doc),
      formWires: f.doc.form.handlers,
      frame: {
        width: f.doc.form.width,
        height: f.doc.form.height,
        backColor: f.doc.form.backColor,
      },
      ...(f.doc.form.userControl
        ? {}
        : {
            chrome: {
              label: f.doc.form.text,
              flags: formFrameFlags(f.doc.form),
              allowDrop: f.doc.form.allowDrop,
              remember: f.doc.form.startPosition === "remember",
            },
          }),
      ...(f.doc.tray?.length ? { tray: f.doc.tray } : {}),
      ...(f.doc.form.userControl
        ? {
            surface: {
              forwarded: (f.doc.form.exposed ?? []).map((e) => e.name),
              codeProps: codeProperties(f.doc).rows.map((r) => r.key),
              raises: f.doc.form.raises ?? [],
              targets: (f.doc.form.exposed ?? []).map((e) => ({
                name: e.name,
                control: e.control,
                prop: e.prop,
              })),
              codeKinds: Object.fromEntries(codeProperties(f.doc).rows.map((r) => [r.key, r.kind])),
              slots: (f.doc.form.slots ?? []).map((s) => ({ name: s.name, control: s.control })),
            },
          }
        : {}),
    }),
  );
}

/** Every instance method of a form's class, as the handlers its base class
 *  raises by name (runtime.ts's handler table). */
export function formHandlers(doc: FormDoc): BootHandler[] {
  const out = new Map<string, number>();
  for (const m of findClass(outline(doc.code), doc.form.name)?.members ?? [])
    if (m.kind === "method" && !out.has(m.name)) out.set(m.name, m.params.length);
  return [...out].map(([method, arity]) => ({ method, arity }));
}

/** A handle ref, as the bindings send one (`Refs_.get` takes it): the Wren
 *  object the host id names. Every Wrench object is registered under its id,
 *  so the class name is for reading only. */
export interface ObjectRef {
  readonly __ref: readonly [string, string];
}

/** An event argument naming a form (an event's sender, a drop's target). */
export function formArg(id: string): ObjectRef {
  return { __ref: ["Form", id] };
}

const HOST_SOURCE = `class WrenchHost_ {
  static wire_(form, object, event, method, subscribe, arity) {
    if (arity == 0) subscribe.call(Fn.new { form.raise_(method, [null]) })
    if (arity == 1) subscribe.call(Fn.new {|a0| form.raise_(method, [a0]) })
    if (arity == 2) subscribe.call(Fn.new {|a0, a1| form.raise_(method, [a0]) })
    if (arity == 3) subscribe.call(Fn.new {|a0, a1, a2| form.raise_(method, [a0]) })
  }
  // A row control's event reaches the handler with the row's item and its
  // place now (the row goes, events and all, with its item).
  static wireRow_(form, rid, item, object, event, method, subscribe, arity) {
    if (arity == 0) subscribe.call(Fn.new { form.raise_(method, [null, item, WrenchRepeat_.index_(form, rid, item)]) })
    if (arity == 1) subscribe.call(Fn.new {|a0| rowWired_(form, rid, item, method, a0) })
    if (arity == 2) subscribe.call(Fn.new {|a0, a1| rowWired_(form, rid, item, method, a0) })
    if (arity == 3) subscribe.call(Fn.new {|a0, a1, a2| rowWired_(form, rid, item, method, a0) })
  }
  static rowWired_(form, rid, item, method, e) {
    form.raise_(method, [e, item, WrenchRepeat_.index_(form, rid, item)])
  }

}
class WrenchForms_ {
  // A form's designed control (its id in the designer): its widget, or a
  // UserControl's object, which the form's build_() made when it loaded. A
  // copy of a form (Note.new(path)) builds controls of its own.
  static own_(form, id) {
    ensure_(form)
    return form.made_["c"][id]
  }
  // A form's command or popup (R4): its Command or Menu, made by the
  // form's commands_() when it loads.
  static command_(form, id) {
    ensure_(form)
    return form.commands__[id]
  }
  // Where a form's toolbar arrangement is kept: per run (the IDE's project,
  // a made app) when the host says (place_), else by the form's name.
  static place_=(key) { __place = key }
  static toolbarId_(name, docId) { __place == null ? name : "%(__place):%(docId)" }
  // A UserControl's object on a loaded form (F15): its run id is its own.
  static addPart_(fid, part) {
    if (__parts == null) __parts = {}
    __parts[fid] = part
    part.bind_(fid)
  }
  static part_(fid) { __parts == null ? null : __parts[fid] }
  static dropPart_(fid) {
    if (__parts != null) __parts.remove(fid)
  }
  // Forms.X: each form's default copy, made at boot by its run class, and
  // made again (a fresh object, its Load to run again) once the last one
  // has closed.
  static default_(docId, maker) {
    if (__makers == null) __makers = {}
    if (__defaults == null) __defaults = {}
    __makers[docId] = maker
    makeDefault_(docId)
  }
  static makeDefault_(docId) {
    // The run class claims the default copy's run id: the form's own.
    next_(docId, docId, null)
    var form = __makers[docId].call()
    __defaults[docId] = form
    return form
  }
  // Fresh only once the old copy's Unload has finished: inside it (its own
  // code, or another form's during an async Unload) Forms.X is still the
  // closing form, not a new one that would load.
  static form_(docId) {
    var form = __defaults[docId]
    return form.closed_ && !form.loaded_ ? makeDefault_(docId) : form
  }
  // The run id and document the next copy of form docId its run class
  // makes takes: the default copy's run id (docId), or a document's copy's
  // document (the app's document kind asked for a window for it,
  // documentsSource), whose window is made with it.
  static next_(docId, fid, document) {
    if (__next == null) __next = {}
    __next[docId] = [fid, document]
  }
  // A run class's construction takes what is waiting for it before any of
  // the form's own code runs, and keeps it on the object, so a constructor
  // that fails leaves nothing waiting for the next copy.
  static claim_(form, docId) {
    if (__next == null || !__next.containsKey(docId)) return
    form.claimed_ = __next.remove(docId)
  }
  // A form object's first use: its run id (claimed, else a copy's own,
  // "<docId>~<n>") and, for a document's copy, its document.
  static mint_(form, docId) {
    var claim = form.claimed_
    if (claim != null && claim[0] != null) return claim
    __serial = (__serial == null ? 0 : __serial) + 1
    return ["%(docId)~%(__serial)", claim == null ? null : claim[1]]
  }
  // A document app's kind (lib/documents): it asks for a window for each
  // document it opens — a copy of the document form, made with it, shown.
  static documents_(kind, docId, share) {
    __documents = kind
    __shares = share
    kind.onOpen {|e|
      next_(docId, null, e.document)
      __makers[docId].call().show()
    }
  }
  static documents_ { __documents }
  static shares_ { __shares == true }
  // A form object's first use makes its toolkit Form (its base's boot_):
  // its frame (the designer's, a document window's for a document's copy),
  // then ONE post telling the host which run id the Form is (wrench.form) —
  // before any block crosses, so the host attributes its Load, Unload and
  // close box to it — then its size and switches (chrome_), and its
  // lifecycle: Load and Unload (awaited events, each a block of its own)
  // and the close box.
  static frame_(form, docId) {
    var chrome = WrenchChrome_.of_(docId)
    var frame = {}
    for (entry in chrome["frame"]) frame[entry.key] = entry.value
    frame["name"] = "%(WrenchChrome_.run_):%(form.fid_)"
    // A document's copy is made with its document: the window takes its
    // label and its document chrome from it.
    var document = form.document_
    return document == null ? {"frame": frame} : {"frame": frame, "document": document}
  }
  static chrome_(form, docId) {
    var chrome = WrenchChrome_.of_(docId)
    form.setBodySize(chrome["width"], chrome["height"])
    if (chrome["allowDrop"]) form.allowDrop(true)
    // A key held when another window is clicked, or the page loses the
    // keyboard, is released there: the form hears its KeyUp now, not never.
    form.releaseKeysWhenInactive()
    keyed_(form)
  }
  // Remember Position: the window system keeps where the user left this
  // form's window (each copy by its key; a document's by its file), and
  // puts it back there.
  static keyed_(form) {
    var chrome = WrenchChrome_.of_(form.docId_)
    if (!chrome["remember"]) return
    var key = form.key
    if (key == null && form.document_ != null) key = form.document_.path
    var place = "wrench-run:%(WrenchChrome_.place_):%(form.docId_)"
    form.setGeometryPersistenceKey(key == null ? place : "%(place)#%(key)")
  }
  // close() and close(result): closed from now on (Forms.X is a fresh
  // one), its Unload handlers run, then its window goes.
  static close_(form, result) {
    form.closed_ = true
    return form.closeNow_(result)
  }
  // Every form object in use, until it closes (Forms.find).
  static live_(form) {
    if (__live == null) __live = []
    __live.add(form)
  }
  static gone_(form) {
    if (__live == null) return
    var i = __live.count - 1
    while (i >= 0) {
      if (Object.same(__live[i], form)) __live.removeAt(i)
      i = i - 1
    }
  }
  // The loaded form of class cls whose key is key (Forms.find).
  static find_(cls, key) {
    if (__live == null) return null
    for (form in __live) {
      if (form is cls && form.key == key && form.loaded_) return form
    }
    return null
  }
  // A form is loaded on its first use (its controls exist from its Load
  // on). A closed form loads no more: its controls are the ones it had.
  static ensure_(form) {
    if (form.loaded_ || form.closed_) return
    form.load()
  }
  // The form's toolkit Form waits for its Load and Unload (both awaited
  // events): its Load is the system half (its commands, its controls, its
  // UserControls and their Load, its tray, wiring and bound rows), then the
  // method the form's handlers wire Load to; its Unload that method, then
  // the system half. Each is a block of its own, so one that fails stops
  // neither the other nor the close.
  static loading_(form) {
    form.loaded_ = true
    // Its commands and popups, on its window before what its tray and
    // document give it.
    form.commands_()
    // Its controls (control-source.ts), its UserControls among them (F15):
    // each is an object of its class with a surface of its own, made here
    // before anything can raise an event on it; nested ones' Load runs
    // before their host's, and theirs before the form's.
    form.build_()
    WrenchParts_.preview_ = false
    WrenchParts_.start_(form.fid_, WrenchParts_.all_(form.made_, false))
    // The form's components (F16 § 4) and its bound rows (§ 5) exist before
    // its Load runs.
    form.tray_()
    form.wire_()
    form.bindings_()
    if (form.shared_) WrenchTray_.title_(form, ["document.share"])
  }
  static unloading_(form) {
    WrenchBind_.drop_(form)
    WrenchTable_.drop_(form)
    form.trayDrop_()
    // Its UserControls go with it: their Unload, then they are let go; its
    // Repeater rows' too (WrenchParts_.row_), before its lifetime ends.
    WrenchParts_.rowsStop_(form.fid_)
    WrenchParts_.stop_(form.fid_, WrenchParts_.all_(form.made_, true))
    gone_(form)
    // The desktop layer a made visual's form had is free again.
    if (form.layer_ != null) {
      form.layer_.dispose()
      if (__layerForm == form) __layerForm = null
    }
    // Last: from here Forms.X is a fresh copy.
    form.loaded_ = false
  }
  // The method an object's handlers wire its Load or Unload to, with the
  // event's value.
  static wired_(form, event, e) {
    var method = form.wired_(event)
    if (method != null) form.raise_(method, [e])
  }
  // A design-time preview (design-preview.ts): everything a load builds --
  // the parts, the tray, the bound rows -- but no wiring and no Load, and
  // the form is never shown. Its bound rows are isolated: one failing
  // formula leaves the others.
  static preview_(form) {
    WrenchBind_.isolate_ = true
    WrenchRepeat_.limit_ = ${String(REPEATER_GHOST_ROWS)}
    form.loaded_ = true
    form.commands_()
    form.build_()
    WrenchParts_.preview_ = true
    WrenchParts_.start_(form.fid_, WrenchParts_.all_(form.made_, false))
    form.tray_()
    form.bindings_()
  }
  // show(), showDialog() and load() on a form: the toolkit Form's. A show
  // uses its established window lifetime; its Load/Unload blocks belong
  // to the subscribed Form. A dialog sheets onto the calling block's
  // window. If Load fails,
  // the toolkit closes the form: Forms.X is a fresh one.
  static show_(form) {
    if (WrenchDesktop_.kind != null && (form.layer_ != null || __layerForm == null || __layerForm.closed_)) {
      __layerForm = form
      load_(form, null)
      if (form.closed_) {
        if (__layerForm == form) __layerForm = null
        return form
      }
      if (form.layer_ == null) {
        var chrome = WrenchChrome_.of_(form.docId_)
        form.layer_ = tried_(form, Fn.new {
          return WrenchWallpaper_.mountDesktopLayer(form, {
            "kind": WrenchDesktop_.kind,
            "keys": chrome["layerKeys"],
            "background": chrome["layerBackground"] == null ? WrenchLayerColor_.transparent : WrenchLayerColor_.parse(chrome["layerBackground"])
          })
        })
      } else form.layer_.show()
      return form
    }
    tried_(form, Fn.new { form.showNow_() })
    return form
  }
  static showDialog_(form, arg) { tried_(form, Fn.new { form.showDialogNow_(arg) }) }
  static load_(form, arg) { tried_(form, Fn.new { form.loadNow_(arg) }) }
  static tried_(form, fn) {
    var fiber = Fiber.new { fn.call() }
    var result = fiber.try()
    if (fiber.error != null) {
      // Its toolkit Form closed itself (its Load failed): done, no Unload.
      if (form.isClosed()) {
        form.closed_ = true
        form.loaded_ = false
        gone_(form)
      }
      Fiber.abort(fiber.error)
    }
    return result
  }
  static hide_(form) {
    if (form.layer_ != null) {
      form.layer_.hide()
      return form
    }
    if (form.isDialog()) Fiber.abort("%(form) is a dialog: it ends with close(result), not hide().")
    form.hideNow_()
    return form
  }
  static visible_(form) {
    if (form.layer_ != null) return form.layer_.isVisible()
    return form.isVisible()
  }
  static raiseLayers_() {
    for (form in __live) if (form.layer_ != null) form.layer_.show()
  }
  // The form's close box (R3): closing to the tray, it hides while the
  // program has an icon there (not a dialog, not a document window);
  // otherwise it closes, its Unload first.
  static closeBox_(form) {
    if (form.closed_) return
    if (form.document_ == null && WrenchCloseBox_.toTray_ && !form.isDialog()) return form.hide()
    form.close()
  }
}
// What a form's build_() made (control-source.ts) and how code adds to it:
// this.add(c), this.add(c, box), this.add(c, split, "b") (a slot of the
// container), this.remove(c), this.controls and this.group(name). A
// control code adds sits at its own left/top in its frame, its own size
// (its type's when it has none), anchored to the frame's top-left, in front
// of everything there, after every designed control in Tab order.
class WrenchPlace_ {
  static made_() { {"c": {}, "list": [], "groups": {}, "parts": [], "slots": [], "containers": []} }
  static group_(made, name, control) {
    if (!made["groups"].containsKey(name)) made["groups"][name] = []
    made["groups"][name].add(control)
  }
  // The box a container's slot is: made the first time for a keyed one (a
  // TabbedPane's page).
  // The box a container's slot is: made the first time for a keyed one (a
  // TabbedPane's page). Each container's entry is [widget, its slots' boxes,
  // a keyed one's maker or null, its slot names in order]: no name, or one
  // it does not have, is its first (a code-made TabbedPane has no names yet
  // and makes the page asked for).
  static slot_(made, container, name) {
    for (entry in made["slots"]) {
      if (Object.same(entry[0], container)) {
        var boxes = entry[1]
        var names = entry[3]
        var wanted = name
        if (wanted == "") wanted = null
        if (names.count > 0 && (wanted == null || !names.contains(wanted))) wanted = names[0]
        if (wanted == null) return null
        if (boxes.containsKey(wanted)) return boxes[wanted]
        if (entry[2] == null) return null
        var box = entry[2].call(wanted)
        boxes[wanted] = box
        return box
      }
    }
    return null
  }
  // Controls in a slot not laid out yet sit at their rectangle from its
  // top-left; its first size is the frame they are anchored to from then on.
  // A slot has no designed size, so a Fill axis does not keep whatever gap
  // its rectangle happens to leave in that first size (it depends on the
  // size the window opened at, and may be negative): it keeps its leading
  // inset at the far edge too, so a control at the slot's origin fills it.
  static watchSlot_(slot, entries) {
    var done = false
    slot.onResize {|e|
      if (!done && e.id == slot.id && e.width > 0 && e.height > 0) {
        done = true
        for (entry in entries) place_(entry[0], entry[1], e.width.round, e.height.round)
      }
    }
  }
  static place_(w, how, frameWidth, frameHeight) {
    var rect = {"x": w.getLeft(), "y": w.getTop(), "width": w.getWidth().max(1), "height": w.getHeight().max(1)}
    w.widthSizing(sizing_(how[2], rect["width"], how[4]))
    w.heightSizing(sizing_(how[3], rect["height"], how[5]))
    rect["frameWidth"] = how[2] == "fill" ? rect["x"] * 2 + rect["width"] : frameWidth
    rect["frameHeight"] = how[3] == "fill" ? rect["y"] * 2 + rect["height"] : frameHeight
    rect["horizontal"] = how[0]
    rect["vertical"] = how[1]
    w.anchored(rect)
  }
  static sizing_(mode, size, min) {
    if (mode == "fill") return {"mode": "fill", "min": min}
    if (mode == "hug") return {"mode": "hug"}
    return {"mode": "fixed", "size": size}
  }
  static add_(form, control, container, slot) {
    WrenchForms_.ensure_(form)
    var made = form.made_
    var frame = form.surface_
    if (container != null) {
      if (Object.same(container, control)) Fiber.abort("%(control.type) cannot hold itself.")
      var known = false
      for (c in made["containers"]) if (Object.same(c, container)) known = true
      if (!known) Fiber.abort("A control goes inside a container on the form (a Frame, Box, SplitView, TabbedPane…).")
      var box = slot_(made, container, slot)
      frame = box == null ? container : box
    }
    remove_(form, control)
    // Known on the form by an id of its own, as a designed control is by its
    // designer id (the desktop's scripts and tests find it by that).
    if (control.getControlId() == "") {
      __made = (__made == null ? 0 : __made) + 1
      control.controlId("%(form.fid_)/rt_%(__made)")
    }
    var size = WrenchControlSizes_.of_(control)
    var width = control.getWidth() > 0 ? control.getWidth() : size[0]
    var height = control.getHeight() > 0 ? control.getHeight() : size[1]
    var x = control.getLeft()
    var y = control.getTop()
    control.widthSizing({"mode": "fixed", "size": width}).heightSizing({"mode": "fixed", "size": height})
    control.anchored({"x": x, "y": y, "width": width, "height": height, "frameWidth": frame.getWidth(), "frameHeight": frame.getHeight(), "horizontal": "start", "vertical": "start"})
    if (__front == null) __front = 100000
    __front = __front + 1
    control.z(__front)
    frame.child(control)
    made["list"].add(control)
    // A container code made holds the form's controls as a designed one.
    if (WrenchContainers_.is_(control)) {
      made["containers"].add(control)
      var slots = WrenchContainers_.slots_(control)
      if (slots != null) made["slots"].add(slots)
    }
    return control
  }
  static remove_(form, control) {
    var up = control.parent
    if (up != null) up.remove(control)
    if (form != null) {
      var list = form.made_["list"]
      var i = list.count - 1
      while (i >= 0) {
        if (Object.same(list[i], control)) list.removeAt(i)
        i = i - 1
      }
    }
    return control
  }
  // this.controls (name null) and this.group(name), in Tab order.
  static controls_(form, name) {
    WrenchForms_.ensure_(form)
    var made = form.made_
    if (name == null) return made["list"].toList
    var group = made["groups"][name]
    return group == null ? [] : group.toList
  }
}
// The project's UserControls' makers (F15): boot registers one per
// UserControl (its run class is declared after the project's text).
// A form's component tray (F16 § 4): its items by id, per form copy, made
// by the form's generated tray_() when it loads.
class WrenchTray_ {
  static make_(form, id, fn) {
    if (__items == null) __items = {}
    var key = form.fid_
    if (!__items.containsKey(key)) __items[key] = {}
    __items[key][id] = fn.call()
  }
  static own_(form, id) {
    var items = __items == null ? null : __items[form.fid_]
    if (items == null || !items.containsKey(id)) Fiber.abort("The form's components exist once it has loaded.")
    return items[id]
  }
  // Unload: a Timer is cancelled, a Store disposed (its pending save
  // written), a Share's session left; the rest are let go with the form.
  static drop_(form, timers, stores, shares) {
    if (__items == null) return
    var items = __items[form.fid_]
    if (items == null) return
    for (id in timers) if (items.containsKey(id)) items[id].cancel()
    for (id in stores) if (items.containsKey(id)) items[id].dispose()
    for (id in shares) if (items.containsKey(id)) items[id].leave()
    __items.remove(form.fid_)
  }
  // A tray Share's session name: its Session row, else its owner's
  // (trayName_: a form's title, a UserControl's class name).
  static sessionName_(owner) { owner.trayName_ }
  // A tray Share's invite: its Invite row, else the one the program was
  // launched with (Program.launchUrl: a made app opened by an invite) —
  // the first Share a FORM makes takes it; a UserControl's never does
  // (takesLaunchInvite_), so which Share joins does not depend on whether a
  // UserControl's tray was made first — else null: it hosts.
  static invite_(owner, text) {
    if (text is String && text.trim() != "") return text
    if (!owner.takesLaunchInvite_) return null
    if (__launchTaken == true) return null
    __launchTaken = true
    var url = WrenchProgram_.launchUrl()
    return url is String && url.contains(":join?") ? url : null
  }
  // A form's first Store's history is its window's (F16 § 10.5, R6): an
  // UndoHistory that follows the Store's timeline, whose Undo, Redo and
  // jump are the Store's own — the History panel shows its steps, and Undo
  // and Redo act on it. Not on a document window, whose history is its
  // document's.
  static history_(form, id) {
    if (form.document_ != null) return
    var store = own_(form, id)
    var shown = WrenchUndoHistory_.new()
    var follow = Fn.new { shown.timeline(store.history.timeline) }
    store.history.subscribe(follow)
    follow.call()
    shown.onUndo {|e| store.history.undo() }
    shown.onRedo {|e| store.history.redo() }
    shown.onJumpTo {|e| store.history.jumpTo(e.position) }
    form.undoHistory(shown)
    title_(form, ["edit.undo", "edit.redo", "edit.history"])
  }
  // Commands the tray gives the window, at the end of its title list (after
  // a rule when it lists its own).
  static title_(form, ids) {
    var titled = form.getTitleCommands()
    form.titleCommands(titled.isEmpty ? ids : titled + ["separator"] + ids)
  }
}
// A form's bound rows (F16 § 5): bindings_() runs inside one reactive root
// per form copy, so every computed and effect it makes ends with the form.
class WrenchBind_ {
  static start_(form, fn) {
    if (__roots == null) __roots = {}
    drop_(form)
    __roots[form.fid_] = Signal.root {|dispose|
      fn.call()
      return dispose
    }
  }
  static drop_(form) {
    if (__roots == null) return
    var dispose = __roots[form.fid_]
    if (dispose == null) return
    __roots.remove(form.fid_)
    dispose.call()
  }
  // A formula, guarded (F16 § 5.3): a chain that passes through null
  // (store.selection.value.name with nothing selected) gives null
  // instead of aborting; any other error is the formula's.
  static eval_(formula) {
    var fiber = Fiber.new { formula.call() }
    var v = fiber.try()
    if (fiber.error == null) return v
    var message = fiber.error.toString
    if (message.startsWith("Null does not implement '")) return null
    Fiber.abort(fiber.error)
  }
  // A design preview isolates its bindings: a formula that fails is
  // reported with its error and shows its default, and the form's other
  // bound rows still read (one bad formula must not blank them all).
  static isolate_=(on) { __isolate = on }
  // An IDE run pulses the designer's binding cord (F16 § 8.1) each time a
  // bound row pushes a value: pulse is the row's [control id, row key].
  static pulsing_=(on) { __pulsing = on }
  static pulse_(fid, pulse) {
    if (__pulsing == true) Host.postJSON("wrench.bindingPushed", [fid, pulse[0], pulse[1]])
  }
  // A one-way row reads through a cell or computed the formula gives; null
  // (a guarded chain, an empty cell) shows the row's default. A formula
  // that fails tells the designer which binding (the amber cord, F16
  // § 8.1) before the error is the run's.
  static read_(formula, default, label, fid, pulse) {
    var fiber = Fiber.new { eval_(formula) }
    var v = fiber.try()
    if (fiber.error != null) {
      if (__isolate == true) {
        Host.postJSON("wrench.bindingFailed", [fid, label, "%(fiber.error)"])
        return default
      }
      Host.postJSON("wrench.bindingFailed", [fid, label])
      Fiber.abort(fiber.error)
    }
    if (v is Signal || v is Computed) v = v.value
    pulse_(fid, pulse)
    return v == null ? default : v
  }
  // A two-way row needs a cell: what the formula gives must be a Signal.
  static cell_(v, label) {
    if (v is Signal) return v
    Fiber.abort("%(label): the formula is not a cell, so it cannot be written back. Link a Signal (a tray Signal, a record field).")
  }
  // A two-way row whose formula is a chain (store.selection.value.name):
  // an effect follows the chain and links the property to the cell it
  // lands on now — the link moves when the chain does (Signal.link_ keeps
  // one link per property) — and while the chain passes through null the
  // property is unlinked and shows its default.
  static link_(widget, key, label, formula, link, reset, fid, pulse) {
    Signal.effect(Fn.new {
      var fiber = Fiber.new { eval_(formula) }
      var v = fiber.try()
      if (fiber.error != null) {
        if (__isolate == true) {
          Host.postJSON("wrench.bindingFailed", [fid, label, "%(fiber.error)"])
          v = null
        } else {
          Host.postJSON("wrench.bindingFailed", [fid, label])
          Fiber.abort(fiber.error)
        }
      }
      if (v == null) {
        Signal.unlink_(widget, key)
        reset.call(widget)
        return
      }
      var cell = cell_(v, label)
      link.call(widget, cell)
      // The cell's every value reaches the property: each one pulses.
      if (__pulsing == true) {
        Signal.effect(Fn.new {
          cell.value
          pulse_(fid, pulse)
        }, label)
      }
    }, label)
  }
}
// A DataTable designed in Wrench: the VM projects its Items into the
// toolkit's ordinary rows. IDs follow item identity across moves and sorts;
// a Selected cell holds the item, rather than a row number.
class WrenchTable_ {
  static cell_(value) {
    if (value == null) return ""
    if (value is String || value is Num) return value
    return value.toString
  }
  static bind_(form, id, widget, label, source, project, selectedSource) {
    if (__tableStates == null) __tableStates = {}
    var key = "%(form.fid_)/%(id)"
    var state = {"items": {}, "keys": [], "next": 0}
    __tableStates[key] = state
    if (selectedSource != null) {
      widget.rowSelection(true)
      widget.onRowClick(Fn.new {|e|
        var cell = WrenchBind_.cell_(selectedSource.call(), "%(label).Selected")
        cell.set(state["items"][e.id])
      })
    }
    Signal.effect(Fn.new {
      var list = WrenchRepeat_.list_(source, "%(label).Items")
      var selected = selectedSource == null ? null : WrenchBind_.cell_(selectedSource.call(), "%(label).Selected").value
      var oldItems = state["items"]
      var oldKeys = state["keys"]
      var nextItems = {}
      var nextKeys = []
      var rows = []
      var index = 0
      for (item in list) {
        var rowId = null
        for (old in oldKeys) {
          if (!nextItems.containsKey(old) && Object.same(oldItems[old], item)) {
            rowId = old
            break
          }
        }
        if (rowId == null) {
          rowId = state["next"].toString
          state["next"] = state["next"] + 1
        }
        nextItems[rowId] = item
        nextKeys.add(rowId)
        var cellsAndSort = project.call(item, index)
        var cells = cellsAndSort[0].map {|value| cell_(value) }.toList
        var sorts = cellsAndSort[1].map {|value| cell_(value) }.toList
        rows.add({"id": rowId, "cells": cells, "sortKeys": sorts, "selected": selected != null && Object.same(selected, item)})
        index = index + 1
      }
      state["items"] = nextItems
      state["keys"] = nextKeys
      widget.data(rows)
    }, label)
  }
  static drop_(form) {
    if (__tableStates == null) return
    var prefix = "%(form.fid_)/"
    var gone = []
    for (key in __tableStates.keys) if (key.startsWith(prefix)) gone.add(key)
    for (key in gone) __tableStates.remove(key)
  }
}
// A Repeater's rows (F16 § 6, § 10.2): its rows are the generated
// Widget.each over its Items — an item kept by identity keeps its row, a
// new one gets a row the form's row_<id>_(item) builds, a removed one's row
// (its controls, bindings and wiring) is disposed. A row's event reaches
// the handler with its item and its place in the list now.
class WrenchRepeat_ {
  static items_(form) {
    if (form.repeatItems_ == null) form.repeatItems_ = {}
    return form.repeatItems_
  }
  // The items a source gives now: a List, or a Signal, Computed or Fn
  // holding one (read inside the effect, so the rows follow it).
  static list_(v, label) {
    var held = WrenchStore_.items_(v)
    if (held != null) return list_(held, label)
    if (v is Signal || v is Computed) return list_(v.value, label)
    if (v is Fn) return list_(v.call(), label)
    if (v == null) return []
    if (v is List) return v
    if (v is Sequence) return v.toList
    Fiber.abort("%(label): Items must be a List (or a Signal, Computed or Fn holding one), not %(v.type).")
  }
  // A design-time preview builds only the rows the designer itself shows
  // (its ghost rows): a row per item would cost time growing with the data.
  static limit_=(n) { __limit = n }
  // The rows are each's over Items. The list each made them from is kept
  // (a Signal per Repeater): a row's handler finds its item's place in it,
  // and Selected follows it, without running the Items formula again.
  static rows_(form, id, repeater, label, source, render, rowSize) {
    var current = Signal.new([])
    items_(form)[id] = current
    // The rows built now, by index: [item, row, dispose]. A row is built
    // only while the list shows it (the Repeater asks, and gives it back
    // as it leaves), so a list of thousands costs the rows on screen.
    var shown = {}
    var build = Fn.new {|index, row|
      var list = Signal.untrack { current.value }
      if (index >= list.count) return
      var item = list[index]
      var c = System.clock
      Signal.root {|dispose|
        var w = render.call(item, index)
        // The row's content goes with its scope (rebuilt for another item,
        // or given back), as each's rows do.
        Signal.onCleanup { w.dispose() }
        row.child(w)
        shown[index] = [item, row, dispose]
      }
      if (WrenchRowsDebug_.on) System.print("[wrench-rows] %(id): row %(index) built in %(((System.clock - c) * 10000).round / 10) ms")
    }
    var drop = Fn.new {|index|
      var entry = shown.remove(index)
      if (entry != null) entry[2].call()
    }
    repeater.estimatedRowSize = rowSize
    repeater.onRowNeeded {|e| build.call(e.index, e.row) }
    repeater.onRowReleased {|e|
      var entry = shown[e.index]
      if (entry != null && Object.same(entry[1], e.row)) drop.call(e.index)
      e.row.dispose()
    }
    Signal.effect(Fn.new {
      var start = System.clock
      var list = list_(source.call(), label)
      if (__limit != null && list.count > __limit) list = list.take(__limit).toList
      Signal.untrack {
        // The pick is a place to the Repeater; it belongs to an item. The
        // item picked before the change is looked for in the new list, and
        // the pick moves with it (or goes, when the item has).
        var before = current.value
        var at = repeater.selectedIndex
        var picked = at != null && at < before.count ? before[at] : null
        var now = picked == null ? null : indexOf_(list, picked)
        // Moved first, where the old count allows: a shorter list would
        // otherwise drop a pick past its end, and report it.
        if (picked != null && now != at && (now == null || now < before.count)) {
          repeater.selectedIndex = now
        }
        current.set(list)
        repeater.rowCount = list.count
        if (now != null && now != at) repeater.selectedIndex = now
        // A row still shown whose place now holds another item is built
        // again for it (its index and item are what its formulas read).
        for (index in shown.keys.toList) {
          var entry = shown[index]
          if (index < list.count && !Object.same(entry[0], list[index])) {
            var row = entry[1]
            drop.call(index)
            build.call(index, row)
          }
        }
      }
      if (WrenchRowsDebug_.on) {
        var ms = ((System.clock - start) * 10000).round / 10
        System.print("[wrench-rows] %(id): %(list.count) rows, %(shown.count) shown, update %(ms) ms")
      }
    }, label)
    // The rows built when the form goes go with it.
    Signal.onCleanup {
      for (index in shown.keys.toList) drop.call(index)
    }
  }
  // Where an item is in a list, by identity (null: not there).
  static indexOf_(list, item) {
    var i = 0
    for (other in list) {
      if (Object.same(other, item)) return i
      i = i + 1
    }
    return null
  }
  // Where an item's row is now (null once it has gone).
  static index_(form, id, item) {
    var current = items_(form)[id]
    if (current == null) return null
    var i = 0
    for (other in Signal.untrack { current.value }) {
      if (Object.same(other, item)) return i
      i = i + 1
    }
    return null
  }
  // A new row's id suffix, for its controls' ids.
  static next_() {
    __serial = (__serial == null ? 0 : __serial) + 1
    return __serial
  }
  // Selected (two-way): the cell picks the row holding its item; a pick
  // writes the row's item to the cell (null: no row).
  static selected_(form, id, widget, cell, label) {
    var current = items_(form)[id]
    var previous = []
    Signal.effect(Fn.new {
      var item = cell.value
      // The rows' list, tracked: a pick follows the rows as they change.
      var list = current == null ? [] : current.value
      var at = item == null ? null : indexOf_(list, item)
      // The picked item left the list: the cell lets go of it too.
      var left = at == null && item != null && indexOf_(previous, item) != null
      previous = list
      widget.selectedIndex = at
      if (left) Signal.untrack { cell.set(null) }
    }, label)
    widget.onSelectionChange(Fn.new {|e|
      var i = e.selectedIndex
      var list = current == null ? [] : Signal.untrack { current.value }
      cell.set(i == null || i >= list.count ? null : list[i])
    })
  }
}
class WrenchParts_ {
  // A design-time preview builds parts but runs no wiring and no Load.
  static preview_=(on) { __preview = on }
  // Parts made on form fid start (a form's load, a Repeater row's build):
  // the form's stored values for their code properties (F15.3), then each
  // one's components, wiring and bound rows (F16 § 4, § 5) before its Load,
  // as a form's are. Nested ones come first (all_).
  static start_(fid, parts) {
    if (__ran == null) __ran = {}
    for (part in parts) part.commands_()
    for (part in parts) apply_(part, part.props_)
    for (part in parts) {
      if (__scopes == null) __scopes = {}
      var scope = Callbacks_.own_(part.callbackOwner_, Fn.new {|work| work.call() })
      __scopes[part.fid_] = scope
      scope[1].call([Fn.new {
      part.tray_()
      if (__preview != true) part.wire_()
      part.bindings_()
      // Whether its Load ran (not in a design preview): its Unload runs
      // only then.
      __ran[part.fid_] = __preview != true
      if (__preview != true) WrenchForms_.wired_(part, "Load", Refs_.value("FormLoadEvent", {"arg": null}))
      }])
    }
  }
  // They stop (the form unloads, the row goes): each one's Unload, then its
  // bound rows, tables and components, then it is let go.
  static stop_(fid, parts) {
    for (part in parts) {
      var work = Fn.new {
      if (__ran != null && __ran.remove(part.fid_) == true) {
        WrenchForms_.wired_(part, "Unload", Refs_.value("FormUnloadEvent", {}))
      }
      WrenchBind_.drop_(part)
      WrenchTable_.drop_(part)
      part.trayDrop_()
      }
      var scope = __scopes == null ? null : __scopes[part.fid_]
      if (scope == null) work.call() else scope[1].call([work])
      drop_(part.fid_)
    }
    for (part in parts) WrenchForms_.dropPart_(part.fid_)
  }
  // A Repeater row's own parts (a UserControl in its template): they start
  // with the row, before its own bindings (as a form's parts start before
  // its bindings). They stop when the row's item leaves (the host disposes
  // the row's widget and fires its own block) or, kept per form here, when
  // the form closes (close_ calls rowsStop_ first: by then the form's
  // lifetime is over and a host-fired block would be dropped).
  static row_(fid, made, root) {
    var parts = all_(made, false)
    if (parts.isEmpty) return
    start_(fid, parts)
    var entry = [all_(made, true), false]
    if (__rows == null) __rows = {}
    var form = fid.split("/")[0]
    if (!__rows.containsKey(form)) __rows[form] = []
    __rows[form].add(entry)
    root.own { rowStop_(fid, entry) }
  }
  static rowStop_(fid, entry) {
    if (entry[1]) return
    entry[1] = true
    var list = __rows == null ? null : __rows[fid.split("/")[0]]
    if (list != null) {
      var i = list.indexOf(entry)
      if (i >= 0) list.removeAt(i)
    }
    stop_(fid, entry[0])
  }
  // Every row part still running on form fid (its close).
  static rowsStop_(fid) {
    if (__rows == null) return
    var entries = __rows.remove(fid)
    if (entries == null) return
    for (entry in entries) rowStop_(fid, entry)
  }
  static maker_(docId, fn) {
    if (__makers == null) __makers = {}
    __makers[docId] = fn
  }
  // The UserControl a form's control of type name is (the project's,
  // else the first library's that exports one): boot names them.
  static named_(name, docId) {
    if (__named == null) __named = {}
    __named[name] = docId
  }
  static make_(name) {
    var docId = __named == null ? null : __named[name]
    if (docId == null) Fiber.abort("%(name) is not a UserControl this program has.")
    return __makers[docId].call()
  }
  // Every UserControl on a form, nested ones first (their Load runs before
  // their host's), or — hostFirst — after it (Unload's order).
  static all_(made, hostFirst) {
    var out = []
    for (p in made["parts"]) {
      if (hostFirst) out.add(p)
      out.addAll(all_(p.made_, hostFirst))
      if (!hostFirst) out.add(p)
    }
    return out
  }
  static on_(part, event, form, method) {
    if (__partWires == null) __partWires = {}
    var fid = part.fid_
    if (!__partWires.containsKey(fid)) __partWires[fid] = {}
    if (!__partWires[fid].containsKey(event)) __partWires[fid][event] = []
    var owned = Callbacks_.own_(form.callbackOwner_, Fn.new {|e| form.raise_(method, [e]) })
    __partWires[fid][event].add(owned)
  }
  static drop_(fid) {
    var wires = __partWires == null ? null : __partWires.remove(fid)
    if (wires != null) {
      for (handlers in wires.values) {
        for (owned in handlers) Callbacks_.releaseOwned_(owned)
      }
    }
    var scope = __scopes == null ? null : __scopes.remove(fid)
    if (scope != null) Callbacks_.releaseOwned_(scope)
  }
  // An event UserControl fid raises, to the form that placed it. While the
  // form's stored values are applied (before any Load) nothing is raised:
  // no handler could have run yet.
  static raise_(fid, event, fields) {
    if (__applying == true) return
    if (!(fields is Map)) Fiber.abort("raise(event, fields): fields must be a Map.")
    var part = WrenchForms_.part_(fid)
    var declared = part.raises_[event]
    if (declared == null) Fiber.abort("%(part) does not raise %(event): add it to its Raises list.")
    for (key in fields.keys) if (!declared.contains(key)) Fiber.abort("%(part)'s %(event) carries no %(key).")
    var handlers = __partWires == null ? null : __partWires[fid]
    if (handlers == null || !handlers.containsKey(event)) return
    var data = {}
    for (key in fields.keys) data[key] = fields[key]
    data["source"] = {"part_": fid}
    var e = Refs_.value("%(part)%(event)Event", data)
    for (owned in handlers[event]) owned[1].call([e])
  }
  static apply_(part, m) {
    __applying = true
    var fiber = Fiber.new { part.applyProps_(m) }
    var error = fiber.try()
    __applying = false
    if (error != null) Fiber.abort(error)
  }
}
`;

/** What a project's settings make of its prelude. */
export interface PreludeOptions {
  /** Project Properties ▸ App ▸ Close to tray. */
  readonly closeToTray?: boolean;
  /** `localStorage["yore.wrench.rowsDebug"]="1"`: each Repeater update
   *  prints how many rows it built and how long they took (`[wrench-rows]`). */
  readonly rowsDebug?: boolean;
  /** Its forms' frame names start with this (`wrench-run:<serial>`); every
   *  frame is `<run>:<run id>`. */
  readonly run?: string;
  /** Where Remember Position keeps its places (the IDE's project, a made
   *  app). */
  readonly placeKey?: string;
  /** A made visual (a wallpaper or a screensaver): its first form shown goes
   *  on the generated wallpaper service's layer. */
  readonly desktop?: "wallpaper" | "saver";
}

/** Each form's window as its base class makes it (WrenchForms_.boot_). */
function chromeClass(forms: readonly PreludeForm[], opts: PreludeOptions): string {
  const entry = (f: PreludeForm) => {
    const chrome = f.chrome ?? {
      label: f.name,
      flags: {},
      allowDrop: false,
      remember: false,
    };
    return wrenLiteral({
      frame: { label: chrome.label, ...chrome.flags },
      width: f.frame?.width ?? 400,
      height: f.frame?.height ?? 300,
      allowDrop: chrome.allowDrop,
      remember: chrome.remember,
      layerKeys: !!f.formWires?.KeyDown || !!f.formWires?.KeyUp,
      layerBackground: f.frame?.backColor ?? null,
    });
  };
  return [
    "class WrenchChrome_ {",
    `  static run_ { ${wrenString(opts.run ?? "wrench-run:0")} }`,
    `  static place_ { ${wrenString(opts.placeKey ?? "")} }`,
    "  static of_(docId) {",
    "    if (__of == null) {",
    "      __of = {}",
    ...forms.map((f) => `      __of[${wrenString(f.id)}] = ${entry(f)}`),
    "    }",
    "    return __of[docId]",
    "  }",
    "}",
    `class WrenchDesktop_ { static kind { ${wrenLiteral(opts.desktop ?? null)} } }`,
  ].join("\n");
}

/** `Forms.<Name>` — each form of the project, by its class name. */
function formsClass(forms: readonly PreludeForm[]): string {
  return [
    "class Forms {",
    ...forms.map((f) => `  static ${f.name} { WrenchForms_.form_(${wrenString(f.id)}) }`),
    "  static find(formClass, key) { WrenchForms_.find_(formClass, key) }",
    "}",
  ].join("\n");
}

/** The whole prelude for a project's forms. Every registry type gets its
 *  class, used or not, so `is TextBox` checks work whatever is on a form. */
export function preludeSource(
  forms: readonly PreludeForm[],
  userControls: readonly PreludeForm[] = [],
  records: readonly RecordUnit[] = [],
  opts: PreludeOptions = {},
): string {
  const parts = [
    HOST_SOURCE,
    // Close to tray (Project Properties ▸ App): a close box hides its form
    // while the program has an icon in the tray (WrenchForms_.closeBox_).
    ...(opts.closeToTray
      ? [
          'import "system/tray" for Tray as WrenchTrayIcons_',
          "class WrenchCloseBox_ {",
          "  static toTray_ { WrenchTrayIcons_.count() > 0 }",
          "}",
        ]
      : ["class WrenchCloseBox_ {", "  static toTray_ { false }", "}"]),
    chromeClass(forms, opts),
    "class DesignContext { static isDesignMode { false } }",
    `class WrenchRowsDebug_ { static on { ${String(opts.rowsDebug === true)} } }`,
    // `live { … }` on a form or a UserControl, a Record's cells and a bound
    // row's computed are std/signal values (F16 § 2.1, § 3, § 5); the
    // prelude's own WrenchBind_ names both classes, so the import is
    // unconditional.
    'import "std/signal" for Signal, Computed',
    // A tray Timer is std/timers' Timer (F16 § 4.4).
    ...([...forms, ...userControls].some((f) => f.tray?.some((t) => t.kind === "Timer"))
      ? ['import "std/timers" for Timer']
      : []),
    // A tray Store is lib/store's (F16 § 7): imported when one exists, and
    // a Repeater's Items reads a Store or Query through WrenchStore_ — the
    // one class in the prelude that names them, so a project without a
    // Store never loads the module.
    ...([...forms, ...userControls].some((f) => f.tray?.some((t) => t.kind === "Store"))
      ? [
          'import "lib/store" for Store, Query',
          'import "gui/undo-history" for UndoHistory as WrenchUndoHistory_',
          "class WrenchStore_ {",
          "  static items_(v) { (v is Store || v is Query) ? v.items : null }",
          "}",
        ]
      : [
          "class WrenchStore_ {",
          "  static items_(v) { null }",
          "}",
          // Named by WrenchTray_.history_, which only a Store reaches.
          "class WrenchUndoHistory_ {}",
        ]),
    // A tray Share is lib/share's (F16 § 7.5): imported when one exists.
    ...([...forms, ...userControls].some((f) => f.tray?.some((t) => t.kind === "Share"))
      ? ['import "lib/share" for Share']
      : []),
    // The running program (a tray Share's launch invite; the Verbs and
    // Exports registered after the project compiles, verbsSource).
    'import "system/program" for Program as WrenchProgram_',
    'import "system/wallpaper" for Wallpaper as WrenchWallpaper_',
    'import "std/color" for Color as WrenchLayerColor_',
    // A form's commands and popups are the toolkit's Command and Menu
    // (formCommandLines), and so is a tray Share's Share…: imported under
    // names of the prelude's own, so the project may still declare a
    // class Command or Menu.
    ...([...forms, ...userControls].some(
      (f) => f.commands?.length || f.tray?.some((t) => t.kind === "Share"),
    )
      ? ['import "gui/commands" for Command as WrenchCommand_']
      : []),
    ...([...forms, ...userControls].some((f) => f.popups?.length)
      ? ['import "gui/toolkit" for Menu as WrenchMenu_']
      : []),
    // The project's Records (F16 § 3): their classes before anything that
    // names them.
    ...records.map(recordSource),
    formsClass(forms),
    // Every form's and UserControl's controls class (control-source.ts):
    // the designer's controls, made over the generated widget classes.
    ...buildImports([...forms, ...userControls]),
    controlSizesSource(),
    containerSlotsSource(),
    ...forms.map((f) => buildSourceOf(f, "form")),
    ...userControls.map((u) => buildSourceOf(u, "part")),
    // The forms' base classes compile with the project's text
    // (formBasesSource, projectSource): a formula may name a class a
    // module declares, which the prelude — compiled before the text —
    // cannot. `Form` is imported here so they find it.
    ...(forms.length ? ['import "gui/form" for Form'] : []),
    // `live { … }` on a form or a UserControl is a Computed (F16 § 2.1).
    ...(forms.length || userControls.length ? ['import "std/signal" for Signal'] : []),
    // What a UserControl's class says it is: the live check compiles it as
    // written; a run reads it as its base class (runnableUserControlCode).
    ...(userControls.length ? ["class UserControl {}"] : []),
    ...userControls.map((u) =>
      userControlBaseSource({
        id: u.id,
        name: u.name,
        handlers: u.handlers ?? [],
        // Its getters, tray, bound rows and Repeaters, as a form's base gets.
        ...bootFormParts(u),
        surface: u.surface ?? { forwarded: [], codeProps: [], raises: [] },
      }),
    ),
  ];
  return parts.join("\n") + "\n";
}

/** Each form's base class (formBaseSource), compiled as the first part of
 *  the project's text (projectSource): before the form's own code, which
 *  declares the form on it (runnableFormCode), and in the same compile as
 *  the modules, so a tray item's value or a bound row's formula may name a
 *  class a module declares (Habits' streak). Empty without forms. */
export function formBasesSource(forms: readonly PreludeForm[]): string {
  return forms
    .map((f) =>
      formBaseSource({
        id: f.id,
        name: f.name,
        handlers: f.handlers ?? [],
        ...bootFormParts(f),
      }),
    )
    .join("\n");
}

/** A handler the boot subclass can raise: its method name and arity. */
export interface BootHandler {
  readonly method: string;
  readonly arity: number;
}

/** A form as its base and run classes need it. */
export interface BootForm {
  readonly id: string;
  readonly name: string;
  /** The user's class declares `construct new()`: the run class calls it. */
  readonly userConstructor: boolean;
  readonly handlers: readonly BootHandler[];
  /** The form's controls, commands and popups: one getter each. */
  readonly objects: readonly { readonly id: string; readonly name: string }[];
  readonly formWires?: Readonly<Record<string, string>>;
  readonly controls?: readonly PreludeControl[];
  readonly commands?: readonly CommandSpec[];
  /** Its popup menus, its toolbar slot's defaults and its title list
   *  (formCommandLines). */
  readonly popups?: readonly PopupSpec[];
  readonly toolbar?: FormToolbarSpec;
  readonly titleCommands?: readonly string[];
  /** Its component tray (F16 § 4): one getter each, made in `tray_()`. */
  readonly tray?: readonly TrayItemSpec[];
  /** Its bound rows (F16 § 5); absent: none. */
  readonly bindings?: readonly BootBinding[];
  /** Its Repeaters (F16 § 6); absent: none. */
  readonly repeaters?: readonly BootRepeater[];
  /** Tables whose columns and row source Wrench designed. */
  readonly tables?: readonly BootDataTable[];
}

/** A form's controls, commands and popups, as its base class's getters. */
export function formObjects(form: {
  readonly controls: readonly {
    readonly id: string;
    readonly name: string;
    readonly type?: string;
    readonly parent?: string;
  }[];
  readonly commands?: readonly CommandSpec[];
  readonly popups?: readonly PopupSpec[];
}): { id: string; name: string }[] {
  // A Repeater's template controls exist once per row (F16 § 6.1): they are
  // not members of the form, so `doneBox` is never ambiguous.
  const under = templateMap(form.controls.map((c) => ({ ...c, type: c.type ?? "" })));
  return [
    ...form.controls.filter((c) => !under.has(c.id)).map((c) => ({ id: c.id, name: c.name })),
    ...(form.commands ?? []).map((m) => ({ id: m.id, name: m.name })),
    ...(form.popups ?? []).map((p) => ({ id: p.id, name: p.name })),
  ];
}

/** Everything a form's base class needs from its document beyond its
 *  handlers: its getters, its tray, its bound rows and its Repeaters. One
 *  place, so the boot and the Edit-and-Continue re-emit cannot drift. */
export function bootFormParts(doc: {
  readonly controls: readonly PreludeControl[];
  readonly commands?: readonly CommandSpec[];
  readonly popups?: readonly PopupSpec[];
  readonly toolbar?: FormToolbarSpec;
  readonly titleCommands?: readonly string[];
  readonly tray?: readonly TrayItemSpec[];
  readonly form?: { readonly handlers?: Readonly<Record<string, string>> };
  readonly formWires?: Readonly<Record<string, string>>;
}): Pick<
  BootForm,
  | "objects"
  | "tray"
  | "bindings"
  | "repeaters"
  | "tables"
  | "controls"
  | "commands"
  | "popups"
  | "toolbar"
  | "titleCommands"
  | "formWires"
> {
  const bindings = [...formBindings(doc.controls), ...commandBindings(doc.commands ?? [])];
  const repeaters = formRepeaters(doc.controls);
  const tables = formDataTables(doc.controls);
  return {
    objects: formObjects(doc),
    controls: doc.controls,
    commands: doc.commands,
    ...(doc.popups?.length ? { popups: doc.popups } : {}),
    ...(doc.toolbar ? { toolbar: doc.toolbar } : {}),
    ...(doc.titleCommands?.length ? { titleCommands: doc.titleCommands } : {}),
    formWires: doc.form?.handlers ?? doc.formWires,
    ...(doc.tray?.length ? { tray: doc.tray } : {}),
    ...(bindings.length ? { bindings } : {}),
    ...(repeaters.length ? { repeaters } : {}),
    ...(tables.length ? { tables } : {}),
  };
}

/** One bound row's line in bindings_() / rowBindings_(): a one-way row is
 *  a computed over the formula (a cell or computed the formula gives is
 *  read through); a two-way row links the cell. */
function bindingLine(target: string, b: BootBinding): string {
  const label = wrenString(b.label);
  const fallback = wrenLiteral(b.default);
  const pulse = `[${wrenString(b.id)}, ${wrenString(b.key)}]`;
  if (!b.twoWay)
    return `${target}.${b.setter} = Signal.computed(Fn.new { WrenchBind_.read_(Fn.new { ${b.formula} }, ${fallback}, ${label}, fid_, ${pulse}) }, ${label})`;
  const stem = `${defined(b.setter[0], "required b.setter[0]").toUpperCase()}${b.setter.slice(1)}`;
  return `WrenchBind_.link_(${target}, ${wrenString(b.setter)}, ${label}, Fn.new { ${b.formula} }, Fn.new {|w, cell| w.link${stem}(cell) }, Fn.new {|w| w.${b.setter} = ${fallback} }, fid_, ${pulse})`;
}

/** A bound table's two arrays, evaluated once per item inside its effect. */
function tableProjectionSource(table: BootDataTable): string {
  const lines = table.spec.columns.map((column, i) => {
    const cell = column.cell.trim() || '""';
    return `var cell${String(i)} = ${cell}`;
  });
  const cells = table.spec.columns.map((_, i) => `cell${String(i)}`).join(", ");
  const sorts = table.spec.columns
    .map((column, i) => (column.sort?.trim() ? column.sort : `cell${String(i)}`))
    .join(", ");
  return `Fn.new {|item, index|\n        ${lines.join("\n        ")}\n        return [[${cells}], [${sorts}]]\n      }`;
}

function tableLines(table: BootDataTable): string[] {
  const target = `this.${table.name}`;
  const columns = table.spec.columns.map(({ id, header, width, align, sortable }) => ({
    id,
    header,
    width,
    align,
    sortable,
  }));
  return [
    `      ${target}.columns(${wrenLiteral(columns)})`,
    ...(table.spec.persistKey
      ? [`      ${target}.persist(${wrenString(table.spec.persistKey)})`]
      : []),
    ...(table.spec.source === "static"
      ? [`      ${target}.data(${wrenLiteral(staticTableRows(table.spec))})`]
      : table.items
        ? [
            `      WrenchTable_.bind_(this, ${wrenString(table.id)}, ${target}, ${wrenString(table.name)}, Fn.new { ${table.items} }, ${tableProjectionSource(table)}, ${table.selected ? `Fn.new { ${table.selected} }` : "null"})`,
          ]
        : []),
  ];
}

function wireLine(
  form: string,
  object: string,
  target: string,
  event: string,
  method: string,
  arity: number,
  row?: { rid: string; key: string },
): string {
  const label = [
    form,
    ...(!row ? [] : [wrenString(row.rid), row.key]),
    wrenString(object),
    wrenString(event),
    wrenString(method),
  ];
  const subscription = `Fn.new {|fn| ${target}.on${event}(fn) }`;
  return `WrenchHost_.${row ? "wireRow_" : "wire_"}(${[...label, subscription, arity].join(", ")})`;
}

function controlWires(
  form: Pick<BootForm, "controls">,
  row?: { rid: string; key: string },
): string[] {
  const under = templateMap(form.controls ?? []);
  return (form.controls ?? []).flatMap((c) => {
    const rid = under.get(c.id);
    if (row ? rid !== row.rid : rid !== undefined) return [];
    const target = row ? `row[${wrenString(c.name)}]` : `this.${c.name}`;
    return Object.entries(c.handlers ?? {}).map(([event, method]) => {
      const builtin = builtinControlType(c.type);
      if (!builtin)
        return `WrenchParts_.on_(${target}, ${wrenString(event)}, this, ${wrenString(method)})`;
      const arity = Object.keys(eventOf(builtin.desc, event)?.args ?? {}).length;
      return wireLine("this", c.name, target, event, method, arity, row);
    });
  });
}

/** A form's base class: what its `is Form` compiles against at run time. */
export function formBaseName(formName: string): string {
  return `${formName}__Form_`;
}

/** A runtime error's text with the run's generated class names read as the
 *  form they belong to: `Form1__Run_ does not implement 'nope()'` is
 *  `Form1 does not implement 'nope()'` (a form's run class and base class
 *  are its own class to the user). */
export function programErrorText(text: string): string {
  return text.replace(/\b(\w+?)__(?:Run_|Form_)\b/g, "$1");
}

/** The run class that makes a form's default copy (`Forms.Detail`). */
export function runClassName(formName: string): string {
  return `${formName}__Run_`;
}

/**
 * A form's code as the run compiles it: exactly the text the editor has,
 * with the form class's superclass `Form` read as its base class
 * (`class Note is Note__Form_`), which gives every copy of the form — the
 * default one and each `Note.new(…)` — its controls, its lifecycle and its
 * handlers. Only that one token changes, so every line is where the editor
 * has it. Null when the form's class does not say `is Form`.
 */
export function runnableFormCode(code: string, formName: string): string | null {
  const tokens = tokenize(code);
  for (let i = 0; i + 3 < tokens.length; i++) {
    const [c, n, is, sup] = [
      defined(tokens[i], "required tokens[i]"),
      defined(tokens[i + 1], "required tokens[i + 1]"),
      defined(tokens[i + 2], "required tokens[i + 2]"),
      defined(tokens[i + 3], "required tokens[i + 3]"),
    ];
    if (c.text !== "class" || n.text !== formName || is.text !== "is") continue;
    if (sup.text !== "Form") return null;
    return code.slice(0, sup.start) + formBaseName(formName) + code.slice(sup.end);
  }
  return null;
}

/** One form's base class, declared in the prelude before the project's text.
 *  It has a getter per control, command and popup (`button1`), so the form's code
 *  reaches them as members of `this`, and every copy of the form has its
 *  own. `raise_` dispatches by name to the handlers that exist, passing the
 *  first `arity` arguments (null past the event's own). Edit and Continue
 *  re-swaps it (WrenVM.hotSwap) when the form's handler set changes. It IS
 *  a toolkit Form, made the first time anything on it is used (`id_`,
 *  `fid_`): Wren runs a superclass's constructor only through `super(…)`,
 *  and a form class with a constructor of its own does not call it, so the
 *  base makes its Form with the generated late constructor (`lateNew_`,
 *  WrenchForms_.boot_), whose Load and Unload run the form's lifecycle
 *  (FORM_RUN_MEMBERS). */
export function formBaseSource(form: Omit<BootForm, "userConstructor">): string {
  const docId = wrenString(form.id);
  const lines = [
    `class ${formBaseName(form.name)} is Form {`,
    `  fid_ {`,
    `    if (_fid == null) boot_()`,
    `    return _fid`,
    `  }`,
    // Every host member of the toolkit Form reads id_: the Form is made
    // before the first one runs.
    `  id_ {`,
    `    if (_fid == null) boot_()`,
    `    return super.id_`,
    `  }`,
    // Its run id (and a document's copy's document) first, so the members
    // its making calls find it made.
    `  boot_() {`,
    `    var made = WrenchForms_.mint_(this, ${docId})`,
    `    _fid = made[0]`,
    `    _document = made[1]`,
    // The toolkit Form's own members, through super: a form's code may name
    // a handler like one of them (`onLoad(e)`).
    `    super.lateNew_(WrenchForms_.frame_(this, ${docId}))`,
    `    Host.postJSON("wrench.form", [Refs_.ref(this), _fid])`,
    `    WrenchForms_.chrome_(this, ${docId})`,
    `    super.onLoad {|e| WrenchForms_.loading_(this) }`,
    `    super.onLoad {|e| WrenchForms_.wired_(this, "Load", e) }`,
    // Toolkit disposal can also close this Form. Keep its default copy
    // through Unload; unloading_ makes the next access create a fresh one.
    `    super.onUnload {|e|`,
    `      closed_ = true`,
    `      WrenchForms_.wired_(this, "Unload", e)`,
    `    }`,
    `    super.onUnload {|e| WrenchForms_.unloading_(this) }`,
    `    super.onCloseRequest {|e| WrenchForms_.closeBox_(this) }`,
    `    formWire_()`,
    `    WrenchForms_.live_(this)`,
    `  }`,
    `  docId_ { ${docId} }`,
    ...FORM_RUN_MEMBERS.map((m) => `  ${m.replace("NAME", wrenString(form.name))}`),
    // A tray Share's default session name, and the one owner whose first
    // Share takes the launch invite (WrenchTray_).
    "  trayName_ { title }",
    "  takesLaunchInvite_ { true }",
    // Its controls: the prelude's controls class builds them (control-source.ts).
    `  build_() { ${buildClassName(form.name)}.build_(this) }`,
    ...objectGetters(form),
    ...formCommandLines(form, { id: form.id, name: form.name }),
    "  formWire_() {",
    ...Object.entries(form.formWires ?? {})
      .filter(([event]) => event !== "Load" && event !== "Unload")
      .map(
        ([event, method]) =>
          `    ${wireLine("this", "", "this", event, method, Object.keys(eventOf(FormDesc, event)?.args ?? {}).length)}`,
      ),
    "  }",
    "  wired_(event) {",
    ...["Load", "Unload"].flatMap((event) =>
      form.formWires?.[event]
        ? [`    if (event == ${wrenString(event)}) return ${wrenString(form.formWires[event])}`]
        : [],
    ),
    "    return null",
    "  }",
    "  wire_() {",
    ...controlWires(form).map((line) => `    ${line}`),
    ...(form.commands ?? []).flatMap((c) =>
      c.handler
        ? [
            `    ${wireLine("this", c.name, `this.${c.name}`, "Run", c.handler, Object.keys(eventOf(CommandDesc, "Run")?.args ?? {}).length)}`,
          ]
        : [],
    ),
    ...trayWires(form),
    "  }",
    ...boundRowsLines(form, { window: true }),
  ];
  // The form's handlers by name (the toolkit Form has none of its own).
  lines.push("  raise_(method, args) {");
  for (const h of form.handlers) {
    const args = Array.from(
      { length: h.arity },
      (_, i) => `args.count > ${String(i)} ? args[${String(i)}] : null`,
    );
    // `this.` is required: a capitalised bare name (`Loaded`) is a
    // module variable.
    lines.push(
      `    if (method == ${wrenString(h.method)}) return this.${h.method}(${args.join(", ")})`,
    );
  }
  lines.push("    return null", "  }");
  lines.push("}");
  return lines.join("\n");
}

/** Its tray items' wired events (a Timer's Tick), in its wire_(). */
function trayWires(unit: Pick<BootForm, "tray">): string[] {
  return (unit.tray ?? []).flatMap((t) =>
    Object.entries(t.handlers ?? {}).map(
      ([event, method]) =>
        `    ${wireLine("this", t.name, `this.${t.name}`, event, method, trayKind(t.kind)?.events.find((e) => e.name === event)?.params.length ?? 1)}`,
    ),
  );
}

/** What a form's and a UserControl's base classes share for their bound rows:
 *  each Repeater's row wiring (`rowWire_`), the component tray (a getter per
 *  item, `tray_()` making them and `trayDrop_()` letting them go), the bound
 *  rows (`bindings_()`) and each Repeater row's own (`rowBindings_`). A
 *  window (a form) also gives its first Store's history and its first
 *  Share's Share... to its window; a UserControl has no window. */
function boundRowsLines(
  unit: Pick<BootForm, "name" | "controls" | "tray" | "bindings" | "repeaters" | "tables">,
  opts: { readonly window: boolean },
): string[] {
  return [
    "  rowWire_(id, row, item) {",
    ...(unit.repeaters ?? []).flatMap((r) => [
      `    if (id == ${wrenString(r.id)}) {`,
      ...controlWires(unit, { rid: r.id, key: "item" }).map((line) => `      ${line}`),
      "    }",
    ]),
    "  }",
    // The component tray (F16 § 4): a getter per item, and tray_() making
    // them in order when the form loads (a Computed may name a Signal
    // before it), before any Load. trayDrop_() lets them go at unload.
    ...(unit.tray ?? []).map((t) => `  ${t.name} { WrenchTray_.own_(this, ${wrenString(t.id)}) }`),
    "  tray_() {",
    ...(unit.tray ?? []).flatMap((t) => [
      `    WrenchTray_.make_(this, ${wrenString(t.id)}, Fn.new { ${trayMakerSource(t)} })`,
    ]),
    // The form's first Store's history is its window's (History, Undo, Redo).
    ...(!opts.window ? [] : (unit.tray ?? []))
      .filter((t) => t.kind === "Store")
      .slice(0, 1)
      .map((t) => `    WrenchTray_.history_(this, ${wrenString(t.id)})`),
    // The form's first Share gives its window Share… (F16 § 7.5): a
    // command that shows the session's own invite window.
    ...(opts.window ? shareCommandLines(unit.tray ?? []) : []),
    "  }",
    `  trayDrop_() { WrenchTray_.drop_(this, [${(unit.tray ?? [])
      .filter((t) => t.kind === "Timer")
      .map((t) => wrenString(t.id))
      .join(", ")}], [${(unit.tray ?? [])
      .filter((t) => t.kind === "Store")
      .map((t) => wrenString(t.id))
      .join(", ")}], [${(unit.tray ?? [])
      .filter((t) => t.kind === "Share")
      .map((t) => wrenString(t.id))
      .join(", ")}]) }`,
    // The bound rows (F16 § 5): bindings_() makes them after tray_() and
    // before Load, inside one reactive root the form disposes at unload. A
    // one-way row is a computed over the formula (a cell or computed the
    // formula gives is read through); a two-way row links the cell.
    "  bindings_() {",
    "    WrenchBind_.start_(this, Fn.new {",
    ...(unit.bindings ?? []).map((b) => `      ${bindingLine(`this.${b.control}`, b)}`),
    ...(unit.tables ?? []).flatMap(tableLines),
    // Each Repeater (F16 § 6): its rows follow its Items (the host builds a
    // template copy per item and this class runs rowBindings_ on it), and
    // its Selected cell is linked to the picked row.
    ...(unit.repeaters ?? []).flatMap((r) => [
      ...(r.items !== null
        ? [
            `      WrenchRepeat_.rows_(this, ${wrenString(r.id)}, this.${r.name}, ${wrenString(`${r.name}.Items`)}, Fn.new { ${r.items} }, Fn.new {|item, index| ${buildClassName(unit.name)}.${rowBuilderName(r.id)}(this, item, index) }, ${String(r.rowSize)})`,
          ]
        : []),
      ...(r.selected !== null
        ? [
            `      WrenchRepeat_.selected_(this, ${wrenString(r.id)}, this.${r.name}, WrenchBind_.cell_(${r.selected}, ${wrenString(`${r.name}.Selected`)}), ${wrenString(`${r.name}.Selected`)})`,
          ]
        : []),
    ]),
    "    })",
    "  }",
    // One row's bindings: `row` is the row's controls by name, `item` the
    // item it stands for and `index` its place when it was made (a handler
    // gets the live index). The formulas read `item`/`index` as names.
    `  rowBindings_(id, row, ${ROW_ITEM}, ${ROW_INDEX}) {`,
    ...(unit.repeaters ?? []).flatMap((r) => [
      `    if (id == ${wrenString(r.id)}) {`,
      ...r.rows.map((b) => `      ${bindingLine(`row[${wrenString(b.control)}]`, b)}`),
      "    }",
    ]),
    "  }",
  ];
}

/** A form's getters for its controls, commands and popups: a control is
 *  its widget (the host's), a command its Command and a popup its Menu,
 *  which commands_() made. Each loads the form on first use. */
function objectGetters(form: {
  readonly objects: readonly { readonly id: string; readonly name: string }[];
  readonly commands?: readonly CommandSpec[];
  readonly popups?: readonly PopupSpec[];
}): string[] {
  const made = new Set([
    ...(form.commands ?? []).map((c) => c.id),
    ...(form.popups ?? []).map((p) => p.id),
  ]);
  return form.objects.map((o) =>
    made.has(o.id)
      ? `  ${o.name} { WrenchForms_.command_(this, ${wrenString(o.id)}) }`
      : `  ${o.name} { WrenchForms_.own_(this, ${wrenString(o.id)}) }`,
  );
}

/**
 * A form's Commands-panel commands as Wren over the generated toolkit
 * (R4): `commands_()` makes each one a `Command` (its text, glyph, group,
 * shortcut (its stored chord, passed unchanged), enabled state, tag and — a toggle — its
 * check; a submenu's children too) and each popup a `Menu` of its
 * commands' rows (a name no command has left out, the rules around it
 * tidied). On a form (`window`, its designer id and name), every command
 * goes on the form's window, the toolbar slot is declared with the form's
 * arrangement (kept per run under WrenchForms_.toolbarId_) and its title
 * list is the form's. A UserControl (`window` null) has no window: its
 * commands serve its code and popups. The form's load runs it, each time,
 * before the host adds what its tray and document give the window.
 */
function formCommandLines(
  form: {
    readonly commands?: readonly CommandSpec[];
    readonly popups?: readonly PopupSpec[];
    readonly toolbar?: FormToolbarSpec;
    readonly titleCommands?: readonly string[];
  },
  window: { readonly id: string; readonly name: string } | null,
): string[] {
  const commands = form.commands ?? [];
  const body: string[] = [];
  const added: string[] = [];
  const varOf = new Map<string, string>();
  const build = (parent: string | null): string[] =>
    commandChildren(commands, parent).map((spec) => {
      const v = `c${String(varOf.size)}`;
      varOf.set(spec.name, v);
      const chain = [
        `WrenchCommand_.new(${wrenString(spec.name)}, ${wrenString(spec.text)})`,
        ...(spec.icon ? [`icon(${wrenString(spec.icon)})`] : []),
        `group(${wrenString(spec.group)})`,
        `enabled(${String(spec.enabled)})`,
        ...(spec.toggle ? [`checked(${String(spec.checked)})`] : []),
        `tag(${wrenString(spec.tag)})`,
        ...(spec.shortcut ? [`shortcut(${wrenString(spec.shortcut)})`] : []),
      ];
      body.push(
        `    var ${v} = ${chain.join(".")}`,
        `    _commands[${wrenString(spec.id)}] = ${v}`,
      );
      added.push(v);
      const children = build(spec.id);
      if (children.length) body.push(`    ${v}.submenu([${children.join(", ")}])`);
      return v;
    });
  build(null);
  if (window) {
    for (const v of added) body.push(`    this.addCommand(${v})`);
    const toolbar = form.toolbar ?? { entries: [], labels: "icons" };
    body.push(
      `    this.toolbar(${wrenLiteral(toolbar.entries)}, {"id": WrenchForms_.toolbarId_(${wrenString(window.name)}, ${wrenString(window.id)}), "labels": ${wrenString(toolbar.labels)}})`,
      `    this.titleCommands(${wrenLiteral(form.titleCommands ?? [])})`,
    );
  }
  for (const popup of form.popups ?? []) {
    const items = tidySeparators(
      popup.items.filter((item) => item === "separator" || varOf.has(item)),
      (item) => item === "separator",
    );
    const rows = items.map((item) =>
      item === "separator"
        ? "WrenchMenu_.new().separator()"
        : `${String(varOf.get(item))}.menuItem()`,
    );
    body.push(
      `    _commands[${wrenString(popup.id)}] = WrenchMenu_.new().replaceItems([${rows.join(", ")}])`,
    );
  }
  return ["  commands__ { _commands }", "  commands_() {", "    _commands = {}", ...body, "  }"];
}

/** A tray Share's Share… command's id. */
export const FORM_SHARE_COMMAND = "form.share";

/** The Share… command (`form.share`) a form's first tray Share gives its
 *  window, after its tray is made: the generated Command, run by showing
 *  the session's invite (`Share.showInvite`), listed at the end of the
 *  window's title palette. */
function shareCommandLines(tray: readonly { readonly kind: string; readonly name: string }[]) {
  const share = tray.find((t) => t.kind === "Share");
  if (!share) return [];
  return [
    `    var share = WrenchCommand_.new(${wrenString(FORM_SHARE_COMMAND)}, "Share…").icon("handshake").group("Share")`,
    `    share.onRun {|e| this.${share.name}.showInvite() }`,
    // Live while the session is: once left, its invite has nothing to show.
    `    share.bindEnabled(Fn.new { this.${share.name}.state.value != "left" })`,
    "    this.addCommand(share)",
    "    WrenchTray_.title_(this, [share.id])",
  ];
}

/** The members a placed UserControl's object has whatever it exposes: the
 *  placing control's own (the form's say over it), read and set from code
 *  as on any control (controls/user-control.ts placedMember). */
export const PLACED_MEMBERS: readonly string[] = ["visible", "enabled", "width", "height", "tag"];

/** A UserControl's base class (F15): what its `is UserControl` compiles
 *  against at run time (`class Rating is Rating__UserControl_`). */
export function userControlBaseName(name: string): string {
  return `${name}__UserControl_`;
}

/** A UserControl's code as the run compiles it: its class's superclass
 *  `UserControl` read as its base class; null when it does not say so. */
export function runnableUserControlCode(code: string, name: string): string | null {
  const tokens = tokenize(code);
  for (let i = 0; i + 3 < tokens.length; i++) {
    const [c, n, is, sup] = [
      defined(tokens[i], "required tokens[i]"),
      defined(tokens[i + 1], "required tokens[i + 1]"),
      defined(tokens[i + 2], "required tokens[i + 2]"),
      defined(tokens[i + 3], "required tokens[i + 3]"),
    ];
    if (c.text !== "class" || n.text !== name || is.text !== "is") continue;
    if (sup.text !== "UserControl") return null;
    return code.slice(0, sup.start) + userControlBaseName(name) + code.slice(sup.end);
  }
  return null;
}

/** One UserControl's base class, declared in the prelude (F15). Like a
 *  form's, it has a getter per control on its surface and dispatches its
 *  handlers by name, but it is no window: each instance is embedded in the
 *  form that places it, and gets its run id there (WrenchForms_.addPart_). */
export function userControlBaseSource(
  u: Omit<BootForm, "userConstructor"> & { readonly surface: PreludeSurface },
): string {
  const { forwarded, codeProps, raises } = u.surface;
  const lines = [
    `class ${userControlBaseName(u.name)} {`,
    `  bind_(fid) { _fid = fid }`,
    `  fid_ { _fid }`,
    `  toString { ${wrenString(u.name)} }`,
    `  trayName_ { ${wrenString(u.name)} }`,
    "  takesLaunchInvite_ { false }",
    // WrenchForms_.ensure_ loads a form on its first use; a UserControl is
    // made by the form that places it, as that form loads.
    "  loaded_ { true }",
    "  closed_ { false }",
    `  controls { WrenchPlace_.controls_(this, null) }`,
    `  group(name) { WrenchPlace_.controls_(this, name) }`,
    // Its controls (control-source.ts), on a surface of its own the form
    // that places it sizes and places (F15).
    `  build_() { ${buildClassName(u.name)}.build_(this) }`,
    "  made_ { _made }",
    "  made_=(value) { _made = value }",
    "  surface_ { _surface }",
    "  surface_=(value) { _surface = value }",
    "  repeatItems_ { _repeatItems }",
    "  repeatItems_=(value) { _repeatItems = value }",
    "  host_ { _host }",
    "  callbackOwner_ { surface_ }",
    "  props_ { _props }",
    // Placed on a form as one of its controls (`fid`): built, its surface
    // taking the form's Visible, Enabled and Tag, its forwarded properties
    // the form's stored values. Its code properties' wait for its Load.
    "  place_(host, fid, props) {",
    "    _host = host",
    "    _props = props",
    "    WrenchForms_.addPart_(fid, this)",
    "    build_()",
    ...SURFACE_ROWS.map(
      (r) =>
        `    if (props.containsKey(${wrenString(r.key)})) surface_.${r.setter}(props[${wrenString(r.key)}])`,
    ),
    ...forwarded.map(
      (n) => `    if (props.containsKey(${wrenString(n)})) this.${n} = props[${wrenString(n)}]`,
    ),
    "  }",
    // Each slot is one of its containers (F15.6).
    "  slot_(name) {",
    ...(u.surface.slots ?? []).map(
      (s) => `    if (name == ${wrenString(s.name)}) return _made["c"][${wrenString(s.control)}]`,
    ),
    "    return null",
    "  }",
    ...objectGetters(u),
    ...formCommandLines(u, null),
    "  wired_(event) {",
    ...["Load", "Unload"].flatMap((event) =>
      u.formWires?.[event]
        ? [`    if (event == ${wrenString(event)}) return ${wrenString(u.formWires[event])}`]
        : [],
    ),
    "    return null",
    "  }",
    "  wire_() {",
    ...controlWires(u).map((line) => `    ${line}`),
    ...trayWires(u),
    "  }",
    // Its Repeaters, tray and bound rows, as a form's (F16).
    ...boundRowsLines(u, { window: false }),
    "  raises_ {",
    `    return ${wrenLiteral(Object.fromEntries(raises.map((e) => [e.name, e.params.map((p) => p.name)])))}`,
    "  }",
    // Shown, enabled and its tag are its surface's; its width and height its
    // size on the form (F15).
    ...SURFACE_ROWS.flatMap((r) => [
      `  ${r.key} { surface_.${r.reader}() }`,
      `  ${r.key}=(value) {`,
      `    surface_.${r.setter}(value)`,
      "    return value",
      "  }",
    ]),
    ...(["width", "height"] as const).flatMap((n) => [
      `  ${n} { surface_.get${n === "width" ? "Width" : "Height"}() }`,
      `  ${n}=(value) {`,
      `    if (!(value is Num) || value < 1) Fiber.abort(${wrenString(`${n} must be a number of pixels, 1 or more.`)})`,
      `    surface_.${n}(value)`,
      "    return value",
      "  }",
    ]),
    // Its forwarded properties read and write one of its controls' (F15.3).
    ...forwardedLines(u),
    // One of the events it declares, to the form that placed it.
    `  raise(event, fields) { WrenchParts_.raise_(fid_, event, fields) }`,
    `  raise(event) { WrenchParts_.raise_(fid_, event, {}) }`,
    // A live formula, as on a form (F16 § 2.1).
    `  live(fn) { Signal.computed(fn) }`,
    // The form's stored values for its code properties, through its setters.
    "  applyProps_(m) {",
    ...codeProps.map(
      (n) =>
        `    if (m.containsKey(${wrenString(n)})) this.${n} = ${parsed(u.surface.codeKinds?.[n] ?? "text", `m[${wrenString(n)}]`)}`,
    ),
    "  }",
    "  raise_(method, args) {",
  ];
  for (const h of u.handlers) {
    const args = Array.from(
      { length: h.arity },
      (_, i) => `args.count > ${String(i)} ? args[${String(i)}] : null`,
    );
    lines.push(
      `    if (method == ${wrenString(h.method)}) return this.${h.method}(${args.join(", ")})`,
    );
  }
  lines.push("    return null", "  }", "}");
  // Each event's e: its source (the UserControl) and the fields it carries.
  for (const e of raises) {
    const cls = `${u.name}${e.name}Event`;
    lines.push(
      `class ${cls} {`,
      `  static fromMap_(m) { new_(m) }`,
      `  construct new_(m) { _m = m }`,
      `  source { WrenchForms_.part_(_m["source"]["part_"]) }`,
      ...e.params.map((p) => `  ${p.name} { _m[${wrenString(p.name)}] }`),
      `  preventDefaultCalled_ { false }`,
      `  toString { ${wrenString(cls)} }`,
      `}`,
      `Refs_.registerClass(${wrenString(cls)}, ${cls})`,
    );
  }
  return lines.join("\n");
}

/** One form's run class, declared AFTER the user's text: it makes the
 *  form's default copy, `super()` running the user's own `construct new()`
 *  when there is one. */
export function bootClassSource(
  form: Pick<BootForm, "name" | "userConstructor"> & { readonly id?: string },
): string {
  // A form's run class first takes the run id or document waiting for it
  // (WrenchForms_.next_ / claim_).
  const body = [
    ...(form.id === undefined ? [] : [`WrenchForms_.claim_(this, ${wrenString(form.id)})`]),
    ...(form.userConstructor ? ["super()"] : []),
  ];
  return [
    `class ${runClassName(form.name)} is ${form.name} {`,
    body.length
      ? ["  construct new() {", ...body.map((line) => `    ${line}`), "  }"].join("\n")
      : "  construct new() {}",
    `}`,
  ].join("\n");
}

/** Every form's run class, and its default copy, registered by id. No form
 *  is loaded yet: that is the startup's (or code's) show(). */
export function bootSource(
  forms: readonly Pick<BootForm, "id" | "name" | "userConstructor">[],
  userControls: readonly Pick<BootForm, "id" | "name" | "userConstructor">[] = [],
  named: readonly { readonly name: string; readonly id: string }[] = [],
): string {
  return [
    ...forms.map((f) => bootClassSource(f)),
    // A UserControl's instances are made when a form that places it loads.
    ...userControls.map((u) =>
      bootClassSource({ name: u.name, userConstructor: u.userConstructor }),
    ),
    ...userControls.map(
      (u) => `WrenchParts_.maker_(${wrenString(u.id)}, Fn.new { ${runClassName(u.name)}.new() })`,
    ),
    // Which UserControl a control's type names: the project's, else the
    // first library's that exports one (the registry's choice).
    ...named.map((u) => `WrenchParts_.named_(${wrenString(u.name)}, ${wrenString(u.id)})`),
    ...forms.map(
      (f) => `WrenchForms_.default_(${wrenString(f.id)}, Fn.new { ${runClassName(f.name)}.new() })`,
    ),
  ].join("\n");
}

/** A verb the program's `Verbs` class answers (G3.4): its static method's
 *  name and whether it takes the `args` Map. */
export interface VerbMethod {
  readonly name: string;
  readonly takesArgs: boolean;
}

/** The static methods of every `class <className>` (`Verbs`, or a document
 *  app's `Exports`) in the project's forms and modules: what
 *  `Apps.tell(app, verb, args)` and the document's Export ▸ can reach. */
export function verbMethods(
  units: readonly { readonly code: string }[],
  className = "Verbs",
): Map<string, VerbMethod> {
  const out = new Map<string, VerbMethod>();
  for (const unit of units) {
    const cls = findClass(outline(unit.code), className);
    for (const m of cls?.members ?? [])
      if (m.kind === "static" && m.params.length <= 1 && !out.has(m.name))
        out.set(m.name, { name: m.name, takesArgs: m.params.length === 1 });
  }
  return out;
}

/** The Verbs class's statics as the program's verbs, and the Exports
 *  class's as its document's export formats (G3.4, R7): one
 *  Program.onVerb / onExport each, whose request answers with what the
 *  static returned. */
export function verbsSource(
  verbs: Iterable<VerbMethod>,
  exports: Iterable<VerbMethod> = [],
): string {
  // The prelude imports Program as WrenchProgram_.
  const lines: string[] = [];
  for (const v of verbs)
    lines.push(
      `WrenchProgram_.onVerb(${wrenString(v.name)}) {|req| req.answer(Verbs.${v.name}(${v.takesArgs ? "req.args" : ""})) }`,
    );
  for (const e of exports)
    if (e.takesArgs)
      lines.push(
        `WrenchProgram_.onExport(${wrenString(e.name)}) {|req| req.answer(Exports.${e.name}(req.value)) }`,
      );
  return lines.join("\n");
}

/** The startup object: show a form (by id), or run `Main.run()`. */
export function startSource(
  startup: { readonly form: string } | "main",
  stopBeforeLoad = false,
): string {
  if (startup === "main") return "Main.run()";
  const form = `WrenchForms_.form_(${wrenString(startup.form)})`;
  // Loaded as show() loads it, up to its bound rows: no Load, never shown.
  return stopBeforeLoad ? `WrenchForms_.preview_(${form})` : `${form}.show()`;
}

/** A new copy of a form, shown (a made app launched again with Launch set
 *  to "new window"): its run class makes it, as the default copy was made. */
export function newCopySource(formName: string): string {
  return `${runClassName(formName)}.new().show()`;
}

/** A document app's kind (R8, lib/documents.ts): declared once the forms
 *  are made, its windows copies of the document form `docId`. */
export function documentsSource(
  spec: {
    readonly type: string;
    readonly label: string;
    readonly icon: string;
    readonly content: string;
    readonly exports: readonly string[];
    readonly share: boolean;
  },
  docId: string,
  scheme: string,
): string {
  const kind = {
    type: spec.type,
    label: spec.label,
    ...(spec.icon ? { icon: spec.icon } : {}),
    content: spec.content,
    exports: [...spec.exports],
    share: spec.share,
    ...(scheme ? { scheme } : {}),
  };
  return [
    'import "lib/documents" for Documents',
    `WrenchForms_.documents_(Documents.kind(${wrenLiteral(kind)}), ${wrenString(docId)}, ${spec.share ? "true" : "false"})`,
  ].join("\n");
}

/** The launch of a document app (R8): its kind opens the files it was
 *  launched with, else (`drafts`) its drafts, else a new draft. */
export function documentsStartSource(drafts: boolean): string {
  return drafts
    ? "WrenchForms_.documents_.start()"
    : 'WrenchForms_.documents_.start({"drafts": false})';
}

/** A form's own events and the value each passes its handler (its
 *  window's, as a control's is its widget's). Load and Unload are Wrench's
 *  lifecycle: Load's `e.arg` is what showDialog(arg) was given. */
export const FORM_EVENTS: readonly (EventSpec & { readonly sample: string | null })[] = [
  {
    name: "Load",
    params: [],
    sample: "FormLoadEvent",
    description:
      "The form is loading; set it up here. A dialog's Load handler gets what showDialog(arg) was given as e.arg.",
  },
  {
    name: "Unload",
    params: [],
    sample: "FormUnloadEvent",
    description: "The form is closing (close(), or the user closed its window).",
  },
  {
    name: "Resize",
    params: [],
    sample: "WidgetResizeEvent",
    description:
      "The form's client area changed size: when it first shows, when the user resizes its window, or when code sets its width or height. Anchored controls have already moved.",
  },
  {
    name: "Click",
    params: [],
    sample: "PressSample",
    description: "The user clicked the form (not a control).",
  },
  {
    name: "DoubleClick",
    params: [],
    sample: "PressSample",
    description: "The user double-clicked the form.",
  },
  {
    name: "KeyDown",
    params: ["e"],
    sample: "KeySample",
    description:
      'A key went down anywhere in the form\'s window (after the focused control heard it): e.key, e.ctrl … A shortcut: if (e.ctrl && e.key == "s") { e.preventDefault() … }.',
  },
  {
    name: "KeyUp",
    params: ["e"],
    sample: "KeySample",
    description: "A key came up anywhere in the form's window.",
  },
  {
    name: "MouseDown",
    params: ["e"],
    sample: "MouseSample",
    description: "A mouse button went down over the form: e.button, e.x, e.y.",
  },
  {
    name: "MouseUp",
    params: ["e"],
    sample: "MouseSample",
    description: "A mouse button came up over the form.",
  },
  {
    name: "MouseMove",
    params: ["e"],
    sample: "MouseSample",
    description: "The pointer moved over the form: e.x, e.y, e.buttons.",
  },
  {
    name: "DragOver",
    params: ["e"],
    sample: "DragOverSample",
    description:
      'A dragged control is over the form (AllowDrop): e.state is "enter", "over" or "leave".',
  },
  {
    name: "Drop",
    params: ["e"],
    sample: "DropSample",
    description:
      "Something was dropped on the form (AllowDrop): e.data is what a dragged control carried (e.dragSource is the control), or e.paths the files from Filer; e.x and e.y say where.",
  },
];

/** A surface's events: its own lifecycle, which runs with the form it is on. */
export const USER_CONTROL_EVENTS = FORM_EVENTS.flatMap((e) =>
  e.name === "Load"
    ? [
        {
          ...e,
          description:
            "The form it is on is loading: set it up here, before the form's own Load runs.",
        },
      ]
    : e.name === "Unload"
      ? [
          {
            ...e,
            description: "The form it is on is closing: this runs after the form's own Unload.",
          },
        ]
      : [],
);

/** The parameters a Repeater row's handler may declare after its event
 *  (F16 § 6.4), as a stub writes them: the item (typed when the Items
 *  formula's type is known) and the row's index. */
export function rowHandlerParams(itemType: string | null): string[] {
  return [itemType ? `${ROW_ITEM} as ${itemType}` : ROW_ITEM, `${ROW_INDEX} as Num`];
}

/** Every object on a form whose events code can handle — the form itself,
 *  each named control, each command — with its events, what each is
 *  wired to, and the type a handler's parameter takes. */
export function eventObjects(
  types: ControlRegistry,
  doc: {
    readonly form?: {
      readonly handlers?: Readonly<Record<string, string>>;
      readonly userControl?: true;
    };
    readonly controls: readonly (PreludeControl & {
      readonly handlers?: Readonly<Record<string, string>>;
    })[];
    readonly commands?: readonly CommandSpec[];
    readonly tray?: readonly TrayItemSpec[];
  },
): EventObject[] {
  // A UserControl's surface has its lifecycle only; a form, its window's events too.
  const own = doc.form?.userControl ? USER_CONTROL_EVENTS : FORM_EVENTS;
  const under = templateMap(doc.controls);
  return [
    {
      name: FORM_OBJECT,
      own: true,
      events: own.map((e) => e.name),
      wired: doc.form?.handlers ?? {},
      samples: Object.fromEntries(own.map((e) => [e.name, e.sample])),
    },
    ...doc.controls
      .filter((c) => c.name)
      .map((c): EventObject => {
        const type = types.type(c.type);
        // A Repeater's template control (F16 § 6.4): its handler also gets
        // the row's item and index.
        const repeater = under.get(c.id);
        const extra =
          repeater === undefined ? undefined : rowHandlerParams(repeaterItemType(doc, repeater));
        return {
          name: c.name,
          events: type.events.map((e) => e.name),
          wired: c.handlers ?? {},
          samples: Object.fromEntries(
            type.events.map((e) => {
              const sample = type.sampleOf(e.name);
              return [e.name, sample && !type.exactSample ? `${sample}(of ${c.type})` : sample];
            }),
          ),
          ...(extra ? { extra } : {}),
        };
      }),
    ...(doc.commands ?? []).map(
      (m): EventObject => ({
        name: m.name,
        events: ["Run"],
        wired: m.handler ? { Run: m.handler } : {},
        samples: { Run: "CommandRunEvent" },
      }),
    ),
    // The component tray (F16 § 4): a kind with events (a Timer's Tick).
    ...(doc.tray ?? []).flatMap((t): EventObject[] => {
      const events = trayKind(t.kind)?.events ?? [];
      if (!events.length) return [];
      return [
        {
          name: t.name,
          events: events.map((e) => e.name),
          wired: t.handlers ?? {},
          samples: Object.fromEntries(events.map((e) => [e.name, e.sample])),
        },
      ];
    }),
  ];
}
