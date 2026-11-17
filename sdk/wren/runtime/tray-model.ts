// A form's component tray (F16 § 4): the non-visual instances a form owns —
// a Signal (a cell), a Computed (a formula), a Timer — edited in Properties
// and reached from the form's code by name (`todos`, `tick.enabled`). Pure:
// the kinds, the file form of one item, and the Wren that makes it.
//
// The catalog is one list from two declaration sources (§ 4.2): the two
// intrinsic kinds here (std/signal's Signal and Computed, whose Wren source
// carries `#tray`), and every `@wren-tray` TypeScript class the generator
// emits designer metadata for (`tray: true`) — F16.3 adds Timer that way.

import { CONTROL_NAME_RE, FormParseError } from "./names.ts";
import type { EventSpec, PropSpec, PropValue } from "./controls/types.ts";
import type { YamlRecord } from "./project-yaml.ts";
import { DESIGNER_CONTROLS } from "../generated/designer/index.ts";
import type { DesignRow, DesignerControl } from "../bindings/designer.ts";

/** One tray item. `kind` names a catalog kind; `type` is type text (a
 *  Signal's `List(of Todo)`); `value` a Signal's initial expression;
 *  `formula` a Computed's; `props` the kind's other rows; `handlers` as a
 *  control's (a Timer's `Tick`). */
export interface TrayItemSpec {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly type?: string;
  /** A Store's record class (the project's Record it holds): `Todo`. */
  readonly of?: string;
  readonly value?: string;
  readonly formula?: string;
  readonly props: Readonly<Record<string, PropValue>>;
  readonly handlers?: Readonly<Record<string, string>>;
}

/** What a declared row's text means to the item (a Wren kind's
 *  `#trayRow(role = …)`): `type` is type text (the item's type argument,
 *  never passed to its maker); `expression` a Wren expression in the
 *  form's scope, evaluated once when the form loads; `formula` one a
 *  Computed follows (handed over as a `Fn`); `record` the name of one of
 *  the project's Records (the item's type argument too); `component`
 *  another tray item of the form, by name; `invite` an invite, empty for
 *  the one the program was opened with; `title` text, empty for its
 *  owner's name. Without a role a row is a plain value. */
export type TrayRowRole =
  | "type"
  | "expression"
  | "formula"
  | "record"
  | "component"
  | "invite"
  | "title";

/** A kind's Properties row, with what its text means. */
export type TrayRowSpec = PropSpec & { readonly role?: TrayRowRole };

/** A command an item gives its window (`#trayCommand`): the first item of
 *  the kind on a form gives it. `run` is the item's method that runs it,
 *  `enabled` the getter it is enabled while. */
export interface TrayCommandSpec {
  readonly id: string;
  readonly label: string;
  readonly icon: string;
  readonly group: string;
  readonly run: string;
  readonly enabled?: string;
}

/** A class whose rows are one of its members (`#items`): a Repeater's
 *  Items reads that member of it. */
export interface TrayItemsSource {
  readonly module: string;
  readonly className: string;
  readonly member: string;
}

/** A kind in the catalog: what the Toolbox's Components group offers and
 *  what its Properties rows are. */
export interface TrayKindSpec {
  readonly kind: string;
  readonly label: string;
  readonly icon: string;
  readonly description: string;
  /** The Wren module and class an item is an instance of. */
  readonly module: string;
  readonly className: string;
  /** Its own rows beyond (Name): a Wren kind's `#trayRow`s; a generated
   *  kind's are its settable properties. */
  readonly rows: readonly TrayRowSpec[];
  /** Its events, each with the class a handler's parameter takes. */
  readonly events: readonly (EventSpec & { readonly sample: string | null })[];
  /** The instance method, taking nothing, that lets an item go when its
   *  form unloads (a generated kind's `@wren-tray-dispose`: a Timer's
   *  `cancel`); absent, an item is let go with its form. */
  readonly dispose?: string;
  /** A Wren kind's static maker (`#tray(make = …)`), given a map of the
   *  item's rows (each as its role says), its other props and its
   *  `"name"`. Absent (a generated kind): `new`, given its props. */
  readonly make?: string;
  /** The designer editor that edits an item (`#trayEditor`), by id. */
  readonly editor?: string;
  /** The getter whose history a form's window follows (`#trayHistory`):
   *  the form's first such item gives its window History, Undo and Redo. */
  readonly history?: string;
  /** The command a form's first such item gives its window. */
  readonly command?: TrayCommandSpec;
  /** What a connect drag offers from an item (`#connect`): the item itself
   *  (a cell), or these members of it. */
  readonly connect?: "self" | readonly string[];
  /** The member whose rows a Repeater's Items reads (`#items`). */
  readonly items?: string;
}

export const TRAY_KINDS: readonly TrayKindSpec[] = [
  {
    kind: "Signal",
    label: "Signal",
    icon: "cellular-signal-3",
    description:
      "A cell: a value the form's code reads with .value and sets with .set(v), and that a property can follow (and, two ways, write back to).",
    module: "std/signal",
    className: "Signal",
    rows: [
      {
        key: "type",
        label: "Type",
        kind: "text",
        description:
          "What it holds, in the type notation (Num, String, List(of Todo)); empty: anything.",
      },
      {
        key: "value",
        label: "Value",
        kind: "text",
        description: 'What it starts at when the form loads: a Wren expression (0, [], "Ada").',
      },
    ],
    events: [],
  },
  {
    kind: "Computed",
    label: "Computed",
    // Not "calculator": the Toolbox's Sheet wears that, and a palette's
    // glyphs may not repeat.
    icon: "chart-line",
    description:
      "A formula: a value worked out from cells and other formulas, and again whenever they change. The form's code reads it with .value.",
    module: "std/signal",
    className: "Computed",
    rows: [
      {
        key: "formula",
        label: "Formula",
        kind: "text",
        description:
          "A Wren expression in the form's scope (todos.value.count {|t| !t.done.value }); the form's controls, cells and formulas are in reach by name.",
      },
      {
        key: "type",
        label: "Type",
        kind: "text",
        description: "What the formula gives, in the type notation; empty: whatever it returns.",
      },
    ],
    events: [],
  },
  {
    kind: "Store",
    label: "Store",
    icon: "archive",
    description:
      "The form's records, kept live: a list of one of the project's Records that a Repeater's Items, a count label and a selection follow, saved to a file, with undo in the window's History.",
    module: "lib/store",
    className: "Store",
    rows: [
      {
        key: "of",
        label: "Of",
        kind: "text",
        description: "The Record it holds (Todo): one of the project's Records.",
      },
      {
        key: "persist",
        label: "Persist",
        kind: "path",
        description:
          "The file it keeps its records in, as a JSON list (/Home/Documents/Todos.json); empty: kept in memory for the run only.",
      },
      {
        key: "share",
        label: "Share",
        kind: "text",
        description:
          "A Share component of this form (its name) to mirror the records through, so everyone in its session holds them: the list is named after this Store. Empty: not shared.",
      },
    ],
    events: [
      {
        name: "Ready",
        params: ["e"],
        description: "The Store has read its file (or has no file) and can be changed.",
        sample: null,
      },
      {
        name: "Failed",
        params: ["e"],
        description: "The Store could not read its file; e is why.",
        sample: "String",
      },
    ],
    // Its pending save written, its file watch let go. (An intrinsic
    // kind's: a Wren `#trayDispose` declaration once Store's catalog entry
    // comes from its own source.)
    dispose: "dispose",
  },
  {
    kind: "Share",
    label: "Share",
    icon: "user-plus",
    description:
      "A YoreLink session the form hosts when it loads (or joins, with an invite in its Invite row): its state, members and whether it can edit as cells a formula follows; a Store shares its records through it. The running form's title palette has Share…, which shows the session's invite window.",
    module: "lib/share",
    className: "Share",
    rows: [
      {
        key: "session",
        label: "Session",
        kind: "text",
        description:
          "The session's name, shown to the people who join (the form's name when empty).",
      },
      {
        key: "invite",
        label: "Invite",
        kind: "text",
        description:
          "An invite (yorelink:join?…) to join instead of hosting; empty: host. A made app opened with an invite joins it here.",
      },
    ],
    events: [],
    // Its session left. (An intrinsic kind's, as Store's.)
    dispose: "leave",
  },
];

/** A generated kind's row as a Properties row. */
function rowSpec(row: DesignRow): PropSpec {
  const base = { key: row.key, label: row.label, description: row.description };
  switch (row.kind) {
    case "number":
      return { ...base, kind: "number" };
    case "enum":
      return { ...base, kind: "enum", options: row.options ?? [] };
    case "color":
      return { ...base, kind: "color", theme: row.theme === true };
    default:
      return { ...base, kind: row.kind };
  }
}

/** A `@wren-tray` class's generated metadata as a kind. */
function generatedKind(design: DesignerControl): TrayKindSpec {
  return {
    kind: design.widget,
    label: design.widget,
    icon: design.icon,
    description: `A ${design.widget} (${design.module}) the form owns, made with its rows when the form loads.`,
    module: design.module,
    className: design.widget,
    rows: design.rows.map(rowSpec),
    events: design.events.map((e) => ({
      name: e.name,
      params: ["e"],
      description: e.description,
      sample: e.sample ?? null,
    })),
    ...(design.trayDispose !== undefined ? { dispose: design.trayDispose } : {}),
  };
}

/** Every kind: the intrinsic two, then every generated one, by name. */
export const TRAY_KINDS_ALL: readonly TrayKindSpec[] = [
  ...TRAY_KINDS,
  ...DESIGNER_CONTROLS.filter((c) => c.tray).map(generatedKind),
];

/** The defaults a new item of a generated kind starts with (its rows'). */
export function trayKindDefaults(kind: string): Record<string, PropValue> {
  const design = DESIGNER_CONTROLS.find((c) => c.tray && c.widget === kind);
  const out: Record<string, PropValue> = {};
  for (const row of design?.rows ?? [])
    if (row.default !== null && typeof row.default !== "object") out[row.key] = row.default;
  return out;
}

export function trayKind(kind: string): TrayKindSpec | undefined {
  return TRAY_KINDS_ALL.find((k) => k.kind === kind);
}

/** The Wren list a unit's `trayDrop_()` hands `WrenchTray_.drop_` when it
 *  unloads: `[id, Fn]` for each item whose kind declares a dispose member,
 *  newest first, so an item goes before the ones made before it (a Store
 *  before the Share it mirrors through). One list for every kind. */
export function trayDropSource(
  items: readonly TrayItemSpec[],
  kinds: readonly TrayKindSpec[] = TRAY_KINDS_ALL,
): string {
  const drops = [...items].reverse().flatMap((item) => {
    const member = kinds.find((k) => k.kind === item.kind)?.dispose;
    return member ? [`[${JSON.stringify(item.id)}, Fn.new {|item| item.${member}() }]`] : [];
  });
  return `[${drops.join(", ")}]`;
}

/** The imports a unit's tray needs: each generated kind's module and class
 *  (its designer record's), once. The intrinsic kinds (TRAY_KINDS) are
 *  imported by the prelude itself until their declarations are Wren's own. */
export function trayImports(
  items: readonly TrayItemSpec[],
  kinds: readonly TrayKindSpec[] = TRAY_KINDS_ALL,
): string[] {
  const lines = new Set<string>();
  for (const item of items) {
    const kind = kinds.find((k) => k.kind === item.kind);
    if (kind && !TRAY_KINDS.includes(kind))
      lines.add(`import ${JSON.stringify(kind.module)} for ${kind.className}`);
  }
  return [...lines];
}

export function newTrayId(): string {
  return "t_" + Math.random().toString(36).slice(2, 10);
}

/** The Wren expression that makes one item when its form loads. */
export function trayMakerSource(item: TrayItemSpec): string {
  switch (item.kind) {
    case "Signal":
      return `Signal.new(${item.value?.trim() || "null"})`;
    case "Computed":
      return `Signal.computed(Fn.new { ${item.formula?.trim() || "null"} }, ${JSON.stringify(item.name)})`;
    case "Store": {
      const of = item.of?.trim();
      if (!of || !/^[A-Z][A-Za-z0-9]*$/.test(of))
        return `Fiber.abort(${JSON.stringify(`${item.name}: a Store needs one of the project's Records in its Of row.`)})`;
      const path = typeof item.props.persist === "string" ? item.props.persist.trim() : "";
      const share = typeof item.props.share === "string" ? item.props.share.trim() : "";
      let initial: Record<string, unknown>[] = [];
      try {
        const rows: unknown = JSON.parse(
          typeof item.props.initial === "string" ? item.props.initial : "[]",
        );
        if (
          !Array.isArray(rows) ||
          rows.some((row) => typeof row !== "object" || row === null || Array.isArray(row))
        )
          throw new Error("not rows");
        initial = rows as Record<string, unknown>[];
      } catch {
        return `Fiber.abort(${JSON.stringify(`${item.name}: default data must be a list of records.`)})`;
      }
      // The Share is another tray item of the form, by name (made before
      // this one: the tray is made in order) — a name, never an expression.
      if (share && !/^[a-z_][A-Za-z0-9_]*$/.test(share))
        return `Fiber.abort(${JSON.stringify(`${item.name}: the Share row names a Share component of the form (share), not an expression.`)})`;
      let made = `Store.new(${of})`;
      if (initial.length) made += `.seed(${JSON.stringify(initial)})`;
      if (path) made += `.persist(${JSON.stringify(path)})`;
      if (share) made += `.share(${share}, ${JSON.stringify(item.name)})`;
      return made;
    }
    case "Share": {
      const session = typeof item.props.session === "string" ? item.props.session.trim() : "";
      const invite = typeof item.props.invite === "string" ? item.props.invite.trim() : "";
      // An empty Invite row asks the host for one the program was opened
      // with (a made app's invite), else hosts.
      return `Share.open(${session ? JSON.stringify(session) : "WrenchTray_.sessionName_(this)"}, WrenchTray_.invite_(this, ${JSON.stringify(invite)}))`;
    }
    default: {
      // A generated kind: its class's constructor takes its rows as a map.
      const entries = Object.entries(item.props).map(
        ([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`,
      );
      return `${item.kind}.new({${entries.join(", ")}})`;
    }
  }
}

/** The file form of one item, in stable key order; empty parts left out. */
export function trayItemRecord(item: TrayItemSpec): YamlRecord {
  return {
    id: item.id,
    kind: item.kind,
    name: item.name,
    ...(item.type ? { type: item.type } : {}),
    ...(item.of ? { of: item.of } : {}),
    ...(item.value !== undefined ? { value: item.value } : {}),
    ...(item.formula !== undefined ? { formula: item.formula } : {}),
    ...(Object.keys(item.props).length ? { props: { ...item.props } } : {}),
    ...(item.handlers && Object.keys(item.handlers).length
      ? { handlers: Object.fromEntries(Object.entries(item.handlers).sort()) }
      : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown, what: string): string {
  if (typeof value !== "string") throw new FormParseError(`${what} must be a string.`);
  return value;
}

/** One `tray[]` entry of a form's file record. */
export function parseTrayItem(raw: unknown, at: string): TrayItemSpec {
  if (!isRecord(raw)) throw new FormParseError(`${at} must be an object.`);
  const name = str(raw.name, `${at}.name`);
  if (!CONTROL_NAME_RE.test(name) || name.endsWith("_"))
    throw new FormParseError(`${at}.name "${name}" is not a valid name.`);
  const kind = str(raw.kind, `${at}.kind`);
  const props: Record<string, PropValue> = {};
  if (raw.props !== undefined) {
    if (!isRecord(raw.props)) throw new FormParseError(`${at}.props must be an object.`);
    for (const [k, v] of Object.entries(raw.props)) {
      if (v !== null && typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean")
        throw new FormParseError(`${at}.props.${k} must be a string, number, boolean or null.`);
      props[k] = v;
    }
  }
  let handlers: Record<string, string> | undefined;
  if (raw.handlers !== undefined) {
    if (!isRecord(raw.handlers)) throw new FormParseError(`${at}.handlers must be an object.`);
    handlers = {};
    for (const [event, method] of Object.entries(raw.handlers)) {
      if (typeof method !== "string")
        throw new FormParseError(`${at}.handlers.${event} must be a method name.`);
      handlers[event] = method;
    }
  }
  return {
    id: str(raw.id, `${at}.id`),
    kind,
    name,
    ...(raw.type !== undefined ? { type: str(raw.type, `${at}.type`) } : {}),
    ...(raw.of !== undefined ? { of: str(raw.of, `${at}.of`) } : {}),
    ...(raw.value !== undefined ? { value: str(raw.value, `${at}.value`) } : {}),
    ...(raw.formula !== undefined ? { formula: str(raw.formula, `${at}.formula`) } : {}),
    props,
    ...(handlers && Object.keys(handlers).length ? { handlers } : {}),
  };
}
