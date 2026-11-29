// The component-tray kinds a Wren library module declares (F16 § 4): its
// classes' `#tray` attributes, read from the module's outline. A
// TypeScript class says the same with `@wren-tray` (designer metadata);
// a Wren class cannot carry JSDoc, so it carries Wren attributes, which
// the compiler drops. The vocabulary (documented in .claude/rules/wren.md):
//
//   #tray(label = "Signal", icon = "cellular-signal-3", description = "…",
//         make = "tray_")             the class is a kind; `make` is the
//                                      static method that makes an item
//                                      from a map of its rows
//   #trayRow(key = "value", label = "Value", role = "expression",
//            kind = "text", description = "…")   a Properties row, in order
//   #trayEvent(name = "Ready", sample = "String", description = "…")
//   #trayDispose = "dispose"           what lets an item go at unload
//   #trayEditor(id = "record-data", data = "initial")
//                                      Wrench's editor for an item (a
//                                      registered designer editor's id),
//                                      and the prop it keeps its value in
//   #trayHistory = "history"           a window's history follows it
//   #trayCommand(id = …, label = …, icon = …, group = …, run = …,
//                enabled = …)          a command it gives its window
//   #connect                           a connect drag offers the item itself
//   #connect(items, count)             … or these members, in order
//   #items = "items"                   (any class) its rows are this member:
//                                      a Repeater's Items reads it
//
// Pure: the build (scripts/build-wren-bindings.mjs) runs it over every
// library module and emits sdk/wren/generated/tray/index.ts. Anything it
// cannot read is a problem naming the module, class and attribute.

import { outline, type OutlineAttribute, type OutlineClass } from "../outline.ts";
import { GENERATED_DIR, type GeneratedFiles } from "./emit-ts.ts";
import type {
  TrayCommandSpec,
  TrayItemsSource,
  TrayKindSpec,
  TrayRowRole,
  TrayRowSpec,
} from "../runtime/tray-model.ts";
import { defined } from "../invariants.ts";

/** A library module's source, by its module name. */
export interface WrenModuleSource {
  readonly module: string;
  readonly file: string;
  readonly source: string;
}

export interface WrenTrayDeclarations {
  readonly kinds: readonly TrayKindSpec[];
  readonly itemSources: readonly TrayItemsSource[];
  readonly problems: readonly string[];
}

const ROLES: readonly TrayRowRole[] = [
  "type",
  "expression",
  "formula",
  "record",
  "component",
  "invite",
  "title",
];
const ROW_KINDS = ["text", "multiline", "path", "boolean", "number", "list", "readonly"] as const;
type RowKind = (typeof ROW_KINDS)[number];

/** The class attributes this file reads; any other `#tray…` is a typo. */
const CLASS_ATTRIBUTES = new Set([
  "tray",
  "trayRow",
  "trayEvent",
  "trayDispose",
  "trayEditor",
  "trayHistory",
  "trayCommand",
  "connect",
  "items",
]);

const GROUP_KEYS: Readonly<Record<string, readonly string[]>> = {
  tray: ["label", "icon", "description", "make"],
  trayRow: ["key", "label", "role", "kind", "description"],
  trayEvent: ["name", "sample", "description"],
  trayCommand: ["id", "label", "icon", "group", "run", "enabled"],
  trayEditor: ["id", "data"],
};
const REQUIRED: Readonly<Record<string, readonly string[]>> = {
  tray: ["label", "icon", "description", "make"],
  trayRow: ["key", "label", "description"],
  trayEvent: ["name", "description"],
  trayCommand: ["id", "label", "icon", "group", "run"],
  trayEditor: ["id"],
};

/** Every kind and item source the modules declare, in module and class order. */
export function wrenTrayDeclarations(modules: readonly WrenModuleSource[]): WrenTrayDeclarations {
  const kinds: TrayKindSpec[] = [];
  const itemSources: TrayItemsSource[] = [];
  const problems: string[] = [];
  for (const m of modules)
    for (const cls of outline(m.source).classes) {
      const at = `${m.file}: class ${cls.name}`;
      const fail = (message: string) => problems.push(`${at}: ${message}`);
      const read = readClass(m.module, cls, fail);
      if (read.kind) kinds.push(read.kind);
      if (read.items) itemSources.push(read.items);
    }
  return { kinds, itemSources, problems };
}

function group(
  attr: OutlineAttribute,
  fail: (message: string) => void,
): Readonly<Record<string, string>> | null {
  const keys = defined(GROUP_KEYS[attr.name], "required GROUP_KEYS[attr.name]");
  if (!attr.entries) {
    fail(`#${attr.name} is a group: #${attr.name}(${keys.map((k) => `${k} = …`).join(", ")}).`);
    return null;
  }
  const out: Record<string, string> = {};
  for (const e of attr.entries) {
    if (!keys.includes(e.key)) {
      fail(`#${attr.name} has no key "${e.key}" (it takes ${keys.join(", ")}).`);
      return null;
    }
    if (e.value === null || e.value === "") {
      fail(`#${attr.name}'s ${e.key} needs a value.`);
      return null;
    }
    if (e.key in out) {
      fail(`#${attr.name} gives ${e.key} twice.`);
      return null;
    }
    out[e.key] = e.value;
  }
  for (const k of defined(REQUIRED[attr.name], "required REQUIRED[attr.name]"))
    if (!(k in out)) {
      fail(`#${attr.name} needs ${k}.`);
      return null;
    }
  return out;
}

function single(attr: OutlineAttribute, fail: (message: string) => void): string | null {
  if (attr.entries || attr.value === null || attr.value === "") {
    fail(`#${attr.name} takes one value: #${attr.name} = "…".`);
    return null;
  }
  return attr.value;
}

function readClass(
  module: string,
  cls: OutlineClass,
  fail: (message: string) => void,
): { kind?: TrayKindSpec; items?: TrayItemsSource } {
  const attrs = cls.attributes.filter((a) => !a.runtime);
  for (const a of attrs)
    if (!CLASS_ATTRIBUTES.has(a.name) && /^(tray|connect$|items$)/.test(a.name))
      fail(`#${a.name} is not a tray declaration.`);
  const named = (name: string) => attrs.filter((a) => a.name === name);
  const once = (name: string): OutlineAttribute | null => {
    const found = named(name);
    if (found.length > 1) fail(`#${name} is given twice.`);
    return found[0] ?? null;
  };
  /** The class's own members, by name and shape. */
  const member = (name: string) => cls.members.filter((m) => m.name === name && !m.isStatic);
  const getter = (name: string, what: string): boolean => {
    if (member(name).some((m) => m.kind === "getter")) return true;
    fail(`${what} "${name}" is not a getter of the class.`);
    return false;
  };
  const method0 = (name: string, what: string): boolean => {
    if (member(name).some((m) => m.parens && m.params.length === 0 && m.kind === "method"))
      return true;
    fail(`${what} "${name}" is not a method of the class taking nothing (${name}()).`);
    return false;
  };

  let items: TrayItemsSource | undefined;
  const itemsAttr = once("items");
  if (itemsAttr) {
    const name = single(itemsAttr, fail);
    if (name && getter(name, "#items")) items = { module, className: cls.name, member: name };
  }

  const trayAttr = once("tray");
  if (!trayAttr) {
    for (const name of [
      "trayRow",
      "trayEvent",
      "trayDispose",
      "trayEditor",
      "trayHistory",
      "trayCommand",
      "connect",
    ])
      if (named(name).length) fail(`#${name} needs #tray on the class.`);
    return items ? { items } : {};
  }
  const head = group(trayAttr, fail);
  if (!head) return items ? { items } : {};
  if (
    !cls.members.some(
      (m) => m.isStatic && m.name === head.make && m.parens && m.params.length === 1,
    )
  )
    fail(
      `#tray's make "${String(head.make)}" is not a static method of the class taking the rows map.`,
    );

  const rows: TrayRowSpec[] = [];
  for (const a of named("trayRow")) {
    const r = group(a, fail);
    if (!r) continue;
    const kind = (r.kind ?? "text") as RowKind;
    if (!ROW_KINDS.includes(kind)) {
      fail(`#trayRow ${String(r.key)}'s kind "${kind}" is not one of ${ROW_KINDS.join(", ")}.`);
      continue;
    }
    const role = r.role as TrayRowRole | undefined;
    if (role !== undefined && !ROLES.includes(role)) {
      fail(`#trayRow ${String(r.key)}'s role "${role}" is not one of ${ROLES.join(", ")}.`);
      continue;
    }
    if (rows.some((x) => x.key === r.key)) fail(`#trayRow ${String(r.key)} is given twice.`);
    rows.push({
      key: defined(r.key, "required r.key"),
      label: defined(r.label, "required r.label"),
      kind,
      description: defined(r.description, "required r.description"),
      ...(role ? { role } : {}),
    } as TrayRowSpec);
  }
  if (rows.filter((r) => r.role === "type" || r.role === "record").length > 1)
    fail("only one #trayRow may give the item's type (role type or record).");

  const events = named("trayEvent").flatMap((a) => {
    const e = group(a, fail);
    return e
      ? [
          {
            name: defined(e.name, "required e.name"),
            params: ["e"],
            description: defined(e.description, "required e.description"),
            sample: e.sample ?? null,
          },
        ]
      : [];
  });

  const dispose = once("trayDispose");
  const disposeName = dispose ? single(dispose, fail) : null;
  if (disposeName) method0(disposeName, "#trayDispose");
  const editorAttr = once("trayEditor");
  const editor = editorAttr ? group(editorAttr, fail) : null;
  const editorId = editor?.id ?? null;
  const editorData = editor?.data ?? null;
  // The prop an editor keeps its value in is a prop of its own, never a
  // row's (the grid edits rows), spelt as a member name.
  if (editorData !== null) {
    if (!/^[a-z][A-Za-z0-9]*$/.test(editorData))
      fail(
        `#trayEditor's data "${editorData}" is not a prop name (lowercase, letters and digits).`,
      );
    else if (rows.some((r) => r.key === editorData))
      fail(
        `#trayEditor's data "${editorData}" is a row's key: the editor's value is a prop of its own.`,
      );
  }
  const history = once("trayHistory");
  const historyName = history ? single(history, fail) : null;
  if (historyName) getter(historyName, "#trayHistory");
  const commandAttr = once("trayCommand");
  const c = commandAttr ? group(commandAttr, fail) : null;
  let command: TrayCommandSpec | undefined;
  if (c) {
    method0(defined(c.run, "required c.run"), "#trayCommand's run");
    if (c.enabled) getter(c.enabled, "#trayCommand's enabled");
    command = {
      id: defined(c.id, "required c.id"),
      label: defined(c.label, "required c.label"),
      icon: defined(c.icon, "required c.icon"),
      group: defined(c.group, "required c.group"),
      run: defined(c.run, "required c.run"),
      ...(c.enabled ? { enabled: c.enabled } : {}),
    };
  }
  const connectAttr = once("connect");
  let connect: TrayKindSpec["connect"];
  if (connectAttr) {
    if (connectAttr.value !== null) fail("#connect is bare (the item) or a list: #connect(a, b).");
    else if (!connectAttr.entries) connect = "self";
    else {
      const names = connectAttr.entries.map((e) => e.key);
      if (connectAttr.entries.some((e) => e.value !== null))
        fail("#connect lists member names: #connect(items, count).");
      connect = names.filter((n) => getter(n, "#connect"));
    }
  }

  const kind: TrayKindSpec = {
    kind: cls.name,
    label: defined(head.label, "required head.label"),
    icon: defined(head.icon, "required head.icon"),
    description: defined(head.description, "required head.description"),
    module,
    className: cls.name,
    rows,
    events,
    make: defined(head.make, "required head.make"),
    ...(disposeName ? { dispose: disposeName } : {}),
    ...(editorId ? { editor: editorId } : {}),
    ...(editorData ? { editorData } : {}),
    ...(historyName ? { history: historyName } : {}),
    ...(command ? { command } : {}),
    ...(connect ? { connect } : {}),
    ...(items ? { items: items.member } : {}),
  };
  return { kind, ...(items ? { items } : {}) };
}

/** The generated module: the kinds and item sources as data. */
export function emitWrenTrayKinds(
  decl: Pick<WrenTrayDeclarations, "kinds" | "itemSources">,
): GeneratedFiles {
  const header =
    "// GENERATED by scripts/build-wren-bindings.mjs from the Wren library modules' tray\n" +
    "// declarations (#tray, #trayRow, #items, …). Do not edit: change the Wren and regenerate.\n\n";
  return new Map([
    [
      `${GENERATED_DIR}/tray/index.ts`,
      `${header}import type { TrayItemsSource, TrayKindSpec } from "../../runtime/tray-model.ts";

/** The tray kinds the Wren library modules declare (\`#tray\`), in module order. */
export const WREN_TRAY_KINDS: readonly TrayKindSpec[] = ${JSON.stringify(decl.kinds, null, 2)};

/** The classes whose rows are one member (\`#items\`): a Repeater's Items reads it. */
export const WREN_ITEM_SOURCES: readonly TrayItemsSource[] = ${JSON.stringify(decl.itemSources, null, 2)};
`,
    ],
  ]);
}
