// Wrench run-time object model — pure Wren source generation, bun-tested as
// strings and executed against the real VM. No DOM/VFS at load.
//
// The control registry's PropSpec lists are the ONE source for the
// Properties window, this object model, and the editor's completions: every
// property a control shows in Properties is a getter/setter pair here and a
// member in `Text1.` completion.
//
// The prelude is LIBRARY code (createVM's `library` option): it compiles with
// the stdlib bootstrap, so a failure inside a generated setter is attributed
// to the library, never to a line of the user's form text. It declares:
//
//   class WrenchHost_          the host bridge (wrench.get/set/call/…)
//   class Control              base of every control object (name, toString)
//   class Label is Control …   one class per control type, plain type names
//   class Form                 base of the user's `class Form1 is Form`
//   class MsgBox, InputBox     VB-flavoured dialogs as sheets on the run window
//   var Me = null              assigned by the boot source (below)
//   var Button1 = Button.new_("c_9f2", "Button1")   one per control
//
// Wren has no free functions — `MsgBox("hi")` does not compile — so the VB
// globals are classes with a static `show` (`MsgBox.show("hi")`). Constructors
// are not inherited either, so the user's form class is instantiated through a
// one-line subclass the boot source declares after the user's text: the text
// itself runs unmodified and keeps its real line numbers.

import type { CodeEditorCompletionScope } from "../../../sdk/gui/toolkit.ts";
import { FONT_KEYS, controlType, type PropSpec } from "./controls/registry.ts";
import { FORM_OBJECT, handlerName } from "./code-model.ts";

/** A control as the prelude needs it. */
export interface PreludeControl {
  readonly id: string;
  readonly name: string;
  readonly type: string;
}

/** The form's own events, in VB6's order (Load is the default). */
export const FORM_EVENTS: readonly string[] = ["Load", "Unload"];

/** The object id the host bridge uses for the form itself. */
export const FORM_ID = "";

/** Scalar kind of one run-time property, for host-side coercion. */
export type RuntimePropKind = "string" | "number" | "boolean" | "color";

export interface RuntimeProp {
  readonly key: string;
  readonly kind: RuntimePropKind;
  readonly readOnly: boolean;
  readonly description: string;
}

/** Run-time props for a set of PropSpecs: the Font row splits into its five
 *  stored keys, `name` is read-only, everything else reads and writes. */
export function runtimeProps(specs: readonly PropSpec[]): RuntimeProp[] {
  const out: RuntimeProp[] = [];
  for (const spec of specs) {
    if (spec.kind === "font") {
      for (const key of FONT_KEYS)
        out.push({
          key,
          kind: key === "fontSize" ? "number" : key === "fontName" ? "string" : "boolean",
          readOnly: false,
          description: spec.description,
        });
      continue;
    }
    const kind: RuntimePropKind =
      spec.kind === "number"
        ? "number"
        : spec.kind === "boolean"
          ? "boolean"
          : spec.kind === "color"
            ? "color"
            : "string";
    out.push({
      key: spec.key,
      kind,
      readOnly: spec.key === "name" || spec.kind === "readonly",
      description: spec.description,
    });
  }
  return out;
}

/** Methods beyond props, per control type. List controls get VB6's item
 *  methods; every other method is F5 (setFocus, move, zOrder). */
export interface RuntimeMethod {
  readonly name: string;
  readonly params: readonly string[];
  readonly getter?: boolean;
  readonly description: string;
}

const LIST_METHODS: readonly RuntimeMethod[] = [
  { name: "addItem", params: ["text"], description: "Adds an item to the end of the list." },
  { name: "removeItem", params: ["index"], description: "Removes the item at index (from 0)." },
  { name: "clear", params: [], description: "Removes every item." },
  { name: "listCount", params: [], getter: true, description: "How many items the list holds." },
];

export function runtimeMethods(type: string): readonly RuntimeMethod[] {
  return controlType(type).props.some((p) => p.key === "list") ? LIST_METHODS : [];
}

/** The form's run-time props (mirrors props.ts FORM_PROPS). */
export const FORM_RUNTIME_PROPS: readonly RuntimeProp[] = [
  { key: "name", kind: "string", readOnly: true, description: "The form's class name." },
  { key: "caption", kind: "string", readOnly: false, description: "The window's title." },
  { key: "width", kind: "number", readOnly: false, description: "Client width, in pixels." },
  { key: "height", kind: "number", readOnly: false, description: "Client height, in pixels." },
  { key: "backColor", kind: "color", readOnly: false, description: "Background colour." },
];

export const FORM_METHODS: readonly RuntimeMethod[] = [
  { name: "close", params: [], description: "Closes the form and ends the run." },
];

const DIALOG_CLASSES = [
  {
    name: "MsgBox",
    detail: "MsgBox.show(prompt[, title]) — a message on the running form",
  },
  {
    name: "InputBox",
    detail: 'InputBox.show(prompt[, initial]) — asks for text; null when cancelled',
  },
];

/** Wren string literal. */
function lit(text: string): string {
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "\\%").replace(/\n/g, "\\n")}"`;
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

function methodLines(methods: readonly RuntimeMethod[], target: string): string[] {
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
    ...methodLines(runtimeMethods(type), "id_"),
    `}`,
  ].join("\n");
}

/** The whole prelude for one form's controls. Every registry type gets its
 *  class, used or not, so `is TextBox` checks work whatever is on the form. */
export function preludeSource(
  controls: readonly PreludeControl[],
  types: readonly string[],
): string {
  const parts = [
    "// Wrench run-time object model (generated).",
    `class WrenchHost_ {
  static get(id, key) { Host.callJSON("wrench.get", [id, key]) }
  static set(id, key, value) { Host.callJSON("wrench.set", [id, key, value]) }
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
      `  name { WrenchHost_.get(${lit(FORM_ID)}, "name") }`,
      ...accessors(FORM_RUNTIME_PROPS, lit(FORM_ID)),
      ...methodLines(FORM_METHODS, lit(FORM_ID)),
      "  toString { name }",
      "}",
    ].join("\n"),
    `class MsgBox {
  static show(prompt) { show(prompt, "") }
  static show(prompt, title) {
    return Host.callJSON("wrench.msgbox", {"prompt": prompt.toString, "title": title.toString})
  }
}`,
    `class InputBox {
  static show(prompt) { show(prompt, "") }
  static show(prompt, initial) {
    return Host.callJSON("wrench.inputbox", {"prompt": prompt.toString, "initial": initial.toString})
  }
}`,
    "var Me = null",
    ...controls.map(
      (c) => `var ${c.name} = ${controlType(c.type).label}.new_(${lit(c.id)}, ${lit(c.name)})`,
    ),
  ];
  return parts.join("\n") + "\n";
}

/** The class that instantiates the user's form. Declared AFTER the user's
 *  text so the text runs as written; `super()` runs the user's own
 *  `construct new()` when there is one. */
export function bootSource(formName: string, userConstructor: boolean): string {
  const runClass = `${formName}__Run_`;
  return [
    `class ${runClass} is ${formName} {`,
    `  construct new() {${userConstructor ? " super() " : ""}}`,
    `}`,
    `Me = ${runClass}.new()`,
  ].join("\n");
}

/** The one-line dispatch for an event handler. */
export function dispatchSource(object: string, event: string): string {
  return `Me.${handlerName(object, event)}()`;
}

// ── Completion scope (the same specs, as editor data) ─────────────────────

function memberDetail(p: RuntimeProp): string {
  return p.readOnly ? `${p.kind}, read-only` : p.kind;
}

/** `Me`, every control and the VB dialogs, for `CodeEditor.completions`. The
 *  caller merges the stdlib scope in. */
export function completionSymbols(
  controls: readonly PreludeControl[],
): CodeEditorCompletionScope["symbols"] {
  const formMembers = [
    ...FORM_RUNTIME_PROPS.map((p) => ({
      name: p.key,
      kind: "property" as const,
      detail: memberDetail(p),
    })),
    ...FORM_METHODS.map((m) => ({
      name: m.name,
      kind: "method" as const,
      detail: `${m.name}(${m.params.join(", ")})`,
    })),
  ];
  return [
    { name: "Me", kind: "object", detail: "the running form", members: formMembers },
    ...controls.map((c) => {
      const kind = controlType(c.type);
      return {
        name: c.name,
        kind: "object" as const,
        detail: kind.label,
        members: [
          ...runtimeProps(kind.props).map((p) => ({
            name: p.key,
            kind: "property" as const,
            detail: memberDetail(p),
          })),
          ...runtimeMethods(c.type).map((m) => ({
            name: m.name,
            kind: m.getter ? ("property" as const) : ("method" as const),
            detail: m.getter ? "number, read-only" : `${m.name}(${m.params.join(", ")})`,
          })),
        ],
      };
    }),
    ...DIALOG_CLASSES.map((d) => ({
      name: d.name,
      kind: "class" as const,
      detail: d.detail,
      members: [{ name: "show", kind: "method" as const, detail: d.detail }],
    })),
  ];
}

/** Events every object can handle: the form's, then each control's. */
export function eventObjects(
  controls: readonly PreludeControl[],
): { name: string; events: string[] }[] {
  return [
    { name: FORM_OBJECT, events: [...FORM_EVENTS] },
    ...controls.map((c) => ({
      name: c.name,
      events: controlType(c.type).events.map((e) => e.name),
    })),
  ];
}
