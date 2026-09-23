// Wrench run-time object model — pure Wren source generation, bun-tested as
// strings and executed against the real VM. No DOM/VFS at load.
//
// What the program sees is described once, as data, in object-model.ts (the
// control registry's PropSpecs, EventSpecs and MethodSpecs plus the library
// classes). This module turns that into Wren; completion and the Object
// Browser read the same data.
//
// The prelude is LIBRARY code (createVM's `library` option): it compiles with
// the stdlib bootstrap, so a failure inside a generated setter is attributed
// to the library, never to a line of the user's form text. It declares:
//
//   class WrenchHost_          the host bridge (wrench.get/set/call/…)
//   class Control              base of every control object (name, toString)
//   class Label is Control …   one class per control type, plain type names
//   class Form                 base of the user's `class Form1 is Form`
//   class MsgBox, InputBox,    the library classes (object-model.ts)
//         Program, Screen,
//         Printer,
//         Keys, Modifiers,
//         Mouse, Color, Align
//   var Me = null              assigned by the boot source (below)
//   var Button1 = Button.new_("c_9f2", "Button1")   one per control
//
// Wren has no free functions — `MsgBox("hi")` does not compile — so the
// dialogs are classes with a static `show`. Constructors are not inherited
// either, so the user's form class is instantiated through a subclass the
// boot source declares after the user's text: the text itself runs
// unmodified and keeps its real line numbers. That subclass also carries
// `raise_`, the one Wren-side dispatcher: assigning a property that VB6
// raises an event for (Text1.text → Text1_Change) runs the handler right
// there, inside the assignment, as VB6 does.

import type { CodeEditorCompletionScope } from "../../../sdk/gui/toolkit.ts";
import { CONTROL_TYPES, controlType } from "./controls/registry.ts";
import { FORM_OBJECT, handlerName, type EventObject } from "./code-model.ts";
import {
  FORM_EVENTS,
  FORM_METHODS,
  FORM_RUNTIME_PROPS,
  LIBRARY_CLASSES,
  controlClass,
  controlMethods,
  runtimeProps,
  type ModelClass,
  type ModelMember,
  type RuntimeProp,
} from "./object-model.ts";
import type { MethodSpec } from "./controls/registry.ts";
import { PRINTER_PROPS } from "./print-model.ts";

export {
  FORM_EVENTS,
  FORM_METHODS,
  FORM_RUNTIME_PROPS,
  runtimeProps,
  type RuntimeProp,
  type RuntimePropKind,
} from "./object-model.ts";

/** A control as the prelude needs it. */
export interface PreludeControl {
  readonly id: string;
  readonly name: string;
  readonly type: string;
}

/** The object id the host bridge uses for the form itself. */
export const FORM_ID = "";

/** A Wren string literal. */
export function wrenString(text: string): string {
  let out = '"';
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (ch === "\\") out += "\\\\";
    else if (ch === '"') out += '\\"';
    else if (ch === "%") out += "\\%";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (code < 0x20) out += `\\x${code.toString(16).padStart(2, "0")}`;
    else out += ch;
  }
  return out + '"';
}

/** A JSON-ish scalar as Wren source: event arguments. A number that is not
 *  finite, and anything that is not a scalar, is null. */
export function wrenLiteral(value: unknown): string {
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "null";
  if (typeof value === "string") return wrenString(value);
  return "null";
}

function accessors(props: readonly RuntimeProp[], target: string): string[] {
  const lines: string[] = [];
  for (const p of props) {
    if (p.key === "name") continue;
    lines.push(`  ${p.key} { WrenchHost_.get(${target}, "${p.key}") }`);
    if (!p.readOnly)
      lines.push(`  ${p.key}=(value) { WrenchHost_.set(${target}, "${p.key}", value) }`);
  }
  return lines;
}

function methodLines(methods: readonly MethodSpec[], target: string): string[] {
  return methods.map((m) =>
    m.getter
      ? `  ${m.name} { WrenchHost_.call(${target}, "${m.name}", []) }`
      : `  ${m.name}(${m.params.join(", ")}) { WrenchHost_.call(${target}, "${m.name}", [${m.params.join(", ")}]) }`,
  );
}

/** One class per control TYPE (plain type names: `Button`, `TextBox`…). */
function typeClass(type: string): string {
  const kind = controlType(type);
  return [
    `class ${kind.label} is Control {`,
    `  construct new_(id, name) { super(id, name) }`,
    ...accessors(runtimeProps(kind.props), "id_"),
    ...methodLines(controlMethods(type), "id_"),
    `}`,
  ].join("\n");
}

/** A constants-only library class, from its model members. */
function constantClass(cls: ModelClass): string {
  return [
    `class ${cls.name} {`,
    ...cls.members
      .filter((m) => m.kind === "constant")
      .map((m) => `  static ${m.name} { ${m.value} }`),
    "}",
  ].join("\n");
}

function library(name: string): ModelClass {
  const cls = LIBRARY_CLASSES.find((c) => c.name === name);
  if (!cls) throw new Error(`no library class ${name}`);
  return cls;
}

const MSGBOX_SOURCE = `class MsgBox {
${library("MsgBox")
  .members.filter((m) => m.kind === "constant")
  .map((m) => `  static ${m.name} { ${m.value} }`)
  .join("\n")}
  static show(prompt) { show(prompt, "", "ok", "") }
  static show(prompt, title) { show(prompt, title, "ok", "") }
  static show(prompt, title, buttons) { show(prompt, title, buttons, "") }
  static show(prompt, title, buttons, icon) {
    return Host.callJSON("wrench.msgbox", {
      "prompt": prompt.toString,
      "title": title == null ? "" : title.toString,
      "buttons": buttons,
      "icon": icon
    })
  }
}`;

const INPUTBOX_SOURCE = `class InputBox {
  static show(prompt) { show(prompt, "", "") }
  static show(prompt, title) { show(prompt, title, "") }
  static show(prompt, title, initial) {
    return Host.callJSON("wrench.inputbox", {
      "prompt": prompt.toString,
      "title": title == null ? "" : title.toString,
      "initial": initial == null ? "" : initial.toString
    })
  }
}`;

const PROGRAM_SOURCE = `class Program {
  static title { Host.callJSON("wrench.program", "title") }
  static path { Host.callJSON("wrench.program", "path") }
  static end() { Host.callJSON("wrench.program", "end") }
  static beep() { Host.callJSON("wrench.program", "beep") }
}
class Screen {
  static width { Host.callJSON("wrench.program", "screenWidth") }
  static height { Host.callJSON("wrench.program", "screenHeight") }
}`;

const PRINTER_SOURCE = `class Printer {
  static print() { print("") }
  static print(text) { Host.callJSON("wrench.printer", ["print", text.toString]) }
  static newPage() { Host.callJSON("wrench.printer", ["newPage"]) }
  static endDoc() { Host.callJSON("wrench.printer", ["endDoc"]) }
  static killDoc() { Host.callJSON("wrench.printer", ["killDoc"]) }
  static page { Host.callJSON("wrench.printer", ["get", "page"]) }
${PRINTER_PROPS.map(
  (key) =>
    `  static ${key} { Host.callJSON("wrench.printer", ["get", "${key}"]) }\n` +
    `  static ${key}=(value) {\n` +
    `    Host.callJSON("wrench.printer", ["set", "${key}", value])\n` +
    `    return value\n` +
    `  }`,
).join("\n")}
}`;

const COLOR_SOURCE = `class Color {
${library("Color")
  .members.filter((m) => m.kind === "constant")
  .map((m) => `  static ${m.name} { ${m.value} }`)
  .join("\n")}
  static rgb(red, green, blue) { "#" + hex_(red) + hex_(green) + hex_(blue) }
  static hex_(n) {
    var v = n.round
    if (v < 0) v = 0
    if (v > 255) v = 255
    var digits = "0123456789abcdef"
    return digits[(v / 16).floor] + digits[v % 16]
  }
}`;

/** The whole prelude for one form's controls. Every registry type gets its
 *  class, used or not, so `is TextBox` checks work whatever is on the form. */
export function preludeSource(
  controls: readonly PreludeControl[],
  types: readonly string[] = CONTROL_TYPES.map((t) => t.type),
): string {
  const parts = [
    "// Wrench run-time object model (generated).",
    // A setter's host call answers with the handler VB6 would raise for the
    // assignment (Text1_Change), or null; raise_ runs it in place.
    `class WrenchHost_ {
  static get(id, key) { Host.callJSON("wrench.get", [id, key]) }
  static set(id, key, value) {
    var raise = Host.callJSON("wrench.set", [id, key, value])
    if (raise != null && Me != null) Me.raise_(raise, [])
    return value
  }
  static call(id, name, args) { Host.callJSON("wrench.call", [id, name, args]) }
}`,
    `class Control {
  construct new_(id, name) {
    _id = id
    _name = name
  }
  id_ { _id }
  name { _name }
  toString { _name }
}`,
    ...types.map(typeClass),
    [
      "class Form {",
      `  name { WrenchHost_.get(${wrenString(FORM_ID)}, "name") }`,
      ...accessors(FORM_RUNTIME_PROPS, wrenString(FORM_ID)),
      ...methodLines(FORM_METHODS, wrenString(FORM_ID)),
      "  raise_(method, args) { null }",
      "  toString { name }",
      "}",
    ].join("\n"),
    MSGBOX_SOURCE,
    INPUTBOX_SOURCE,
    PROGRAM_SOURCE,
    PRINTER_SOURCE,
    COLOR_SOURCE,
    ...["Keys", "Modifiers", "Mouse", "Align"].map((name) => constantClass(library(name))),
    "var Me = null",
    ...controls.map(
      (c) =>
        `var ${c.name} = ${controlType(c.type).label}.new_(${wrenString(c.id)}, ${wrenString(c.name)})`,
    ),
  ];
  return parts.join("\n") + "\n";
}

/** A handler the boot subclass can raise: its method name and arity. */
export interface BootHandler {
  readonly method: string;
  readonly arity: number;
}

/** The class that instantiates the user's form, declared AFTER the user's
 *  text so the text runs as written; `super()` runs the user's own
 *  `construct new()` when there is one. `raise_` dispatches by name to the
 *  handlers that exist (a property assignment's event). */
export function bootSource(
  formName: string,
  userConstructor: boolean,
  handlers: readonly BootHandler[] = [],
): string {
  const source = runClassSource(formName, userConstructor, handlers);
  return `${source}\nMe = ${runClassName(formName)}.new()`;
}

/** The boot subclass's name. */
export function runClassName(formName: string): string {
  return `${formName}__Run_`;
}

/** The boot subclass alone. Edit and Continue re-swaps it (WrenVM.hotSwap)
 *  when the handler set changes, with `alwaysRaise` so its raise_ method is
 *  never removed by a later swap that has no handlers. */
export function runClassSource(
  formName: string,
  userConstructor: boolean,
  handlers: readonly BootHandler[],
  alwaysRaise = false,
): string {
  const runClass = runClassName(formName);
  const lines = [
    `class ${runClass} is ${formName} {`,
    `  construct new() {${userConstructor ? " super() " : ""}}`,
  ];
  if (handlers.length || alwaysRaise) {
    lines.push("  raise_(method, args) {");
    for (const h of handlers) {
      const args = Array.from(
        { length: h.arity },
        (_, i) => `args.count > ${i} ? args[${i}] : null`,
      );
      // `this.` is required: a capitalised bare name is a module variable.
      lines.push(
        `    if (method == ${wrenString(h.method)}) return this.${h.method}(${args.join(", ")})`,
      );
    }
    lines.push("    return null", "  }");
  }
  lines.push("}");
  return lines.join("\n");
}

/** The one-line dispatch for an event handler that declares `arity`
 *  parameters: the event's first `arity` arguments, null past its end. */
export function dispatchSource(
  object: string,
  event: string,
  args: readonly unknown[] = [],
  arity = args.length,
): string {
  const list = Array.from({ length: arity }, (_, i) => wrenLiteral(args[i]));
  return `Me.${handlerName(object, event)}(${list.join(", ")})`;
}

// ── Completion scope (the same model, as editor data) ─────────────────────

function completionMember(m: ModelMember) {
  const kind =
    m.kind === "method"
      ? ("method" as const)
      : m.kind === "event"
        ? ("event" as const)
        : ("property" as const);
  const detail =
    m.kind === "constant"
      ? `= ${m.value}`
      : m.readOnly
        ? `${m.signature} (read-only)`
        : m.signature;
  return { name: m.name, kind, detail, ...(m.description ? { info: m.description } : {}) };
}

/** Members as `<Name>.` should offer them: no events (they are handlers,
 *  not members), one row per name. */
function memberRows(members: readonly ModelMember[]) {
  const seen = new Set<string>();
  const out: ReturnType<typeof completionMember>[] = [];
  for (const m of members) {
    if (m.kind === "event" || seen.has(m.name)) continue;
    seen.add(m.name);
    out.push(completionMember(m));
  }
  return out;
}

/** One of the user's own members on the form class, for `Me.`. */
export interface UserMember {
  readonly name: string;
  readonly kind: "method" | "getter" | "setter" | "static" | "constructor";
  readonly params: readonly string[];
}

/** `Me` (the form's members plus the user's own), every control, the
 *  library classes, and a bare-word row per handler name — for
 *  `CodeEditor.completions`. The caller merges the stdlib scope in. */
export function completionSymbols(
  controls: readonly PreludeControl[],
  userMembers: readonly UserMember[] = [],
): CodeEditorCompletionScope["symbols"] {
  const own = userMembers
    .filter((m) => m.kind === "method" || m.kind === "getter")
    .map((m) => ({
      name: m.name,
      kind: m.kind === "method" ? ("method" as const) : ("property" as const),
      detail: m.kind === "method" ? `${m.name}(${m.params.join(", ")})` : m.name,
      info: "Declared in this form's code.",
    }));
  const form = [
    ...FORM_RUNTIME_PROPS.map((p) => ({
      name: p.key,
      kind: "property" as const,
      detail: p.readOnly ? `${p.key} (read-only)` : p.key,
      info: p.description,
    })),
    ...FORM_METHODS.map((m) => ({
      name: m.name,
      kind: "method" as const,
      detail: `${m.name}(${m.params.join(", ")})`,
      info: m.description,
    })),
  ];
  const seen = new Set(form.map((m) => m.name));
  const me = [...form, ...own.filter((m) => !seen.has(m.name) && seen.add(m.name))];
  const handlers = eventObjects(controls).flatMap((o) =>
    o.events.map((event) => {
      const params = o.params?.[event] ?? [];
      return {
        name: handlerName(o.name, event),
        kind: "function" as const,
        detail: `${handlerName(o.name, event)}(${params.join(", ")})`,
        info: `The handler for ${o.name}'s ${event} event.`,
        members: [],
      };
    }),
  );
  return [
    {
      name: "Me",
      kind: "object",
      detail: "the running form",
      info: "The running form: its properties, methods, and the ones your code declares.",
      members: me,
    },
    ...controls.map((c) => {
      const cls = controlClass(c.type);
      return {
        name: c.name,
        kind: "object" as const,
        detail: cls.name,
        info: cls.description,
        members: memberRows(cls.members),
      };
    }),
    ...LIBRARY_CLASSES.map((cls) => ({
      name: cls.name,
      kind: "class" as const,
      detail: cls.name,
      info: cls.description,
      members: memberRows(cls.members),
    })),
    ...handlers,
  ];
}

/** Events every object can handle: the form's, then each control's. */
export function eventObjects(controls: readonly PreludeControl[]): EventObject[] {
  return [
    {
      name: FORM_OBJECT,
      events: FORM_EVENTS.map((e) => e.name),
      params: Object.fromEntries(FORM_EVENTS.map((e) => [e.name, e.params])),
    },
    ...controls.map((c) => {
      const events = controlType(c.type).events;
      return {
        name: c.name,
        events: events.map((e) => e.name),
        params: Object.fromEntries(events.map((e) => [e.name, e.params])),
      };
    }),
  ];
}
