import { valueText } from "../../value-text.ts";
import { defined } from "../../invariants.ts";
import { propertyAt } from "../../../std/record.ts";
// The one generic control (plan 2026-09-25-wrench-g1.md § G1.3c-2b): a
// Wrench control IS a toolkit widget. Its type comes from the widget's
// generated designer metadata (`@wren-control`, `@wren-design`), and `build`
// makes the widget and applies each stored row through the row's fluent
// setter; `get` reads it back through the row's reader, so a value the user
// changed (typed, ticked, picked) is live. Wrench adds only what is the
// designer's own: its rows (WRENCH_ROWS below), where a widget sits on a
// fixed-size form (PLACED), and the keys it replays after a held KeyDown
// (run-bridge's M1.7).

import {
  Box,
  Button,
  Checkbox,
  Color,
  Image,
  Input,
  Radio,
  TextArea,
  foregroundColor,
  type Widget,
  Text,
  Select,
} from "../../../gui/toolkit.ts";
import * as Toolkit from "../../../gui/toolkit.ts";
import { storage } from "../../../system/prefs/app-state.ts";
import { DESIGNER_CONTROLS } from "../../generated/designer/index.ts";
import { Font } from "../../../std/font.ts";
import { subscribeHostEvent } from "../../bindings/dispatch.ts";
import type { ClassDesc } from "../../bindings/define.ts";
import type { WrenType } from "../../bindings/types.ts";
import { validateArgs } from "../../../system/scripting/dictionary.ts";
import type { DesignRow, DesignValue, DesignerControl } from "../../bindings/designer.ts";
import { wrapWidget } from "../../generated/gui/toolkit/host.ts";
import { GENERATED_MODULES } from "../../generated/index.ts";
import { stateStyles } from "./state-styles.ts";
import { wrenLiteral, wrenString } from "../wren-literal.ts";
import {
  REPEATER_GHOST_ROWS,
  REPEATER_ITEMS_KEY,
  REPEATER_ROWS_KEY,
  REPEATER_SELECTED_KEY,
  REPEATER_TYPE,
} from "../repeater-model.ts";
import type {
  AnyControlInstance,
  BuildContext,
  ControlMode,
  ControlType,
  EventSpec,
  PropSpec,
  PropValue,
} from "./types.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { setWidgetDesignMode } from "../../../gui/internal/widgets/widget.ts";

/** Every control's widget class, found in the toolkit by the name the
 *  generator gave it (every public widget is a control, G1.5). */
const WIDGETS: Readonly<Record<string, new () => Widget>> = Object.fromEntries(
  DESIGNER_CONTROLS.flatMap((design) => {
    const cls = (Toolkit as Record<string, unknown>)[design.widget];
    return typeof cls === "function" ? [[design.widget, cls as new () => Widget]] : [];
  }),
);

/** The design type of a widget a program made (`Button.new()`): the most
 *  specific designer class it is an instance of, or null. */
export function designTypeOf(widget: Widget): string | null {
  let best: string | null = null;
  for (const [name, cls] of Object.entries(WIDGETS)) {
    if (!(widget instanceof cls)) continue;
    // A subclass (TextArea of a text control) is the more specific match.
    if (best === null || cls.prototype instanceof WIDGETS[best]) best = name;
  }
  return best;
}

/** A stored value as its row's setter takes it. */
function live(kind: PropSpec["kind"], value: PropValue): unknown {
  if (value === null) return null;
  if (kind === "color") return Color.parse(String(value));
  if (kind === "font") return Font.parse(String(value)) ?? Font.parse("default 14px");
  if (kind === "list") return String(value) === "" ? [] : String(value).split("\n");
  return value;
}

/** A value read off a widget, as a `.wrench` file stores it. */
function stored(value: unknown): PropValue {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return value;
  if (Array.isArray(value)) return value.map(String).join("\n");
  return valueText(value);
}

// ── Wrench's own rows ──────────────────────────────────────────────────────
// What the designer knows about a control that the widget does not: its
// name, where it is and how it sizes (the form places it), its Tab order,
// the set it belongs to, and drag and drop (runtime-routed until the
// toolkit has a drag).

interface WrenchRow {
  readonly spec: PropSpec;
  /** Absent: a ControlSpec field, not a stored value. */
  readonly default?: PropValue;
}

const SIZING_OPTIONS = [
  { value: "fixed", label: "Fixed" },
  { value: "hug", label: "Hug" },
  { value: "fill", label: "Fill" },
] as const;

const PLACEMENT: readonly WrenchRow[] = [
  {
    spec: {
      key: "name",
      label: "(Name)",
      kind: "text",
      description:
        "The identifier code uses for this control: a member of its form (button1, or Forms.Main.button1 from elsewhere). Starts with a lowercase letter; letters, digits and underscores only.",
    },
  },
  {
    spec: {
      key: "left",
      label: "Left",
      kind: "number",
      description: "Distance from the left edge of its container, in pixels.",
    },
  },
  {
    spec: {
      key: "top",
      label: "Top",
      kind: "number",
      description: "Distance from the top edge of its container, in pixels.",
    },
  },
  {
    spec: {
      key: "width",
      label: "Width",
      kind: "number",
      min: 1,
      description: "Width of the control, in pixels.",
    },
  },
  {
    spec: {
      key: "height",
      label: "Height",
      kind: "number",
      min: 1,
      description: "Height of the control, in pixels.",
    },
  },
  {
    spec: {
      key: "widthSizing",
      label: "WidthSizing",
      kind: "enum",
      options: SIZING_OPTIONS,
      description:
        'How the control\'s width is decided: "fixed" (its Width), "hug" (its content\'s width) or "fill" (its container\'s space).',
    },
    default: "fixed",
  },
  {
    spec: {
      key: "heightSizing",
      label: "HeightSizing",
      kind: "enum",
      options: SIZING_OPTIONS,
      description:
        'How the control\'s height is decided: "fixed" (its Height), "hug" (its content\'s height) or "fill" (its container\'s space).',
    },
    default: "fixed",
  },
  {
    spec: {
      key: "colSpan",
      label: "Column Span",
      kind: "number",
      min: 1,
      description:
        "How many columns of its grid Box the control spans. Only a control in a Box laid out as a grid has it.",
    },
    default: 1,
  },
  {
    spec: {
      key: "group",
      label: "Group",
      kind: "text",
      description:
        'A set this control belongs to. this.group("digits") lists every control whose Group is digits, in Tab order. Blank is no group.',
    },
    default: "",
  },
];

/** A control the user works (it has events): its Tab order. */
const INTERACTIVE: readonly WrenchRow[] = [
  {
    spec: {
      key: "tabIndex",
      label: "TabIndex",
      kind: "number",
      min: 0,
      description: "The control's position in the form's Tab order.",
    },
  },
];

/** Rows the designer keeps but does not apply: what they do is run-time
 *  behaviour. */
const RUN_ONLY: ReadonlySet<string> = new Set(["visible", "draggable", "allowDrop", "dropFilter"]);

/** Every widget's drag and drop events (the toolkit's drag slice): they do
 *  not make a control one the user works with the keyboard. */
const DRAG_EVENTS: ReadonlySet<string> = new Set(["DragStart", "DragOver", "Drop", "DragEnd"]);

/** The input events the run view routes itself (keys, the pointer, the
 *  focus): Wrench decides which keys to hold and when a press is a drag. */
export const ROUTED_EVENTS: ReadonlySet<string> = new Set([
  "KeyDown",
  "KeyUp",
  "MouseDown",
  "MouseUp",
  "MouseMove",
  "Focus",
  "Blur",
]);

/** A Repeater's own rows (F16 § 6.1): what its template repeats over, the
 *  item the picked row stands for, and how many rows the designer sketches. */
const REPEATER: readonly WrenchRow[] = [
  {
    spec: {
      key: REPEATER_ITEMS_KEY,
      label: "Items",
      kind: "formula",
      description:
        "A formula giving the items, one row each: a List, or a Signal, Computed or Fn holding one (a tray Signal of List(of Todo)). Rows are kept by item identity, so a changed field never rebuilds its row.",
    },
    default: "",
  },
  {
    spec: {
      key: REPEATER_SELECTED_KEY,
      label: "Selected",
      kind: "formula",
      linkable: true,
      description:
        "A cell (a tray Signal) holding the item whose row is picked, two ways: picking a row sets it, setting it picks the row. Needs Selectable.",
    },
    default: "",
  },
  {
    spec: {
      key: REPEATER_ROWS_KEY,
      label: "Rows",
      kind: "number",
      min: 1,
      max: 20,
      description:
        "Design time only: how many rows the designer draws (the template, then faded copies) so the layout is judged with several.",
    },
    default: REPEATER_GHOST_ROWS,
  },
];

/** The table's row source and selected record are Wrench formulas, not
 *  scalar widget setters. Its columns and static rows live in ControlSpec. */
const DATA_TABLE: readonly WrenchRow[] = [
  {
    spec: {
      key: "items",
      label: "Items",
      kind: "formula",
      description: "A Store, Query, Signal or List of records to show when Source is Items.",
    },
    default: "",
  },
  {
    spec: {
      key: "selected",
      label: "Selected",
      kind: "formula",
      linkable: true,
      description: "A cell holding the selected record, linked two ways to the highlighted row.",
    },
    default: "",
  },
];

function wrenchRows(design: DesignerControl): readonly WrenchRow[] {
  return [
    ...PLACEMENT,
    // Every widget can be dragged; one with other events takes the focus.
    ...(design.events.some((e) => !DRAG_EVENTS.has(e.name)) ? INTERACTIVE : []),
    ...(design.widget === REPEATER_TYPE ? REPEATER : []),
    ...(design.widget === "DataTable" ? DATA_TABLE : []),
  ];
}

// ── A widget on a form ─────────────────────────────────────────────────────

/** One fluent call: a member and its arguments. */
type FluentCall = readonly [string, ...(string | number)[]];

/** How a widget sits in a fixed-size box on a form: what its own defaults
 *  would do differently in a flowing layout (a Button's dialog min-width,
 *  a caption that would wrap past its box). One list of fluent calls: the
 *  designer applies it to the widgets it builds, and a running form's Wren
 *  emits it (`sourceCalls`). */
function placedCalls(widget: Widget): readonly FluentCall[] {
  if (widget instanceof Button)
    return [["minW", 0], ["minH", 0], ["overflow", "hidden"], ["nowrap"]];
  if (widget instanceof Checkbox || widget instanceof Radio)
    return [["overflow", "hidden"], ["nowrap"]];
  if (widget instanceof Text) return [["overflow", "hidden"], ["preWrap"], ["lineHeight", 1.2]];
  if (widget instanceof Select || widget instanceof Input) return [["minW", 0]];
  if (widget instanceof TextArea)
    return [
      ["minH", 0],
      ["resizable", "none"],
    ];
  return [];
}

function placed(widget: Widget): void {
  const methods = widget as unknown as Record<string, (...a: unknown[]) => unknown>;
  for (const [member, ...args] of placedCalls(widget)) methods[member].apply(widget, args);
}

/** What would be invisible in the designer is outlined dashed so it can be
 *  found and grabbed — a Row or Box without a border, an Image with no
 *  picture (VB6 outlines an empty Image the same way). An outline takes no
 *  space, so the layout is the running form's. */
function designOutline(widget: Widget): void {
  let invisible: boolean;
  if (widget instanceof Box && widget.getFlow() !== "free") invisible = !widget.isBordered();
  else if (widget instanceof Image) invisible = !widget.getFile();
  else {
    // Any other control that draws nothing of its own (an empty Box, a
    // Spacer): no recipe face, border, background, text or children.
    const paint = widgetKernel(widget).state.paint;
    invisible =
      (paint.recipe ?? "plain") === "plain" &&
      !paint.border &&
      !paint.background &&
      widget.getText() === "" &&
      widget.childNodes.length === 0;
  }
  if (invisible) widget.outline(foregroundColor(0.35), 1, -1, "dashed");
  else widget.noOutline();
}

/** Every generated class by name: a widget's may be in any module of the
 *  toolkit's (`gui/toolkit`, `gui/bars`, `gui/lists`…). */
const GENERATED_CLASSES = new Map<string, unknown>(
  GENERATED_MODULES.flatMap((m) =>
    m.descriptors.flatMap((d) => (d.kind === "topic" ? [] : [[d.name, d] as const])),
  ),
);

/** The stored values already reported as refused: a designer replays every
 *  row on each edit, and one bad value would warn each time. A cache of what
 *  was said, not state any control reads. */
const REFUSED = new Set<string>();

/** A stored value a setter refused (a hand-edited file, an older save, or a
 *  setter bug) is reported once; `yore.wrench.propsDebug` adds the error's
 *  stack on every replay. */
function warnRefused(type: string, key: string, value: PropValue, error: unknown): void {
  const said = `${type}.${key}=${JSON.stringify(value)}`;
  const message = error instanceof Error ? error.message : String(error);
  if (!REFUSED.has(said)) {
    if (REFUSED.size >= 256) REFUSED.clear();
    REFUSED.add(said);
    console.warn(`[wrench-props] ${type} ${key} = ${JSON.stringify(value)} refused: ${message}`);
  }
  if (storage.get("yore.wrench.propsDebug") === "1")
    console.debug("[wrench-props]", `${said} refused:`, error);
}

/** A control type for one widget's designer metadata. */
export function widgetControlType(design: DesignerControl): ControlType {
  const Cls = propertyAt(WIDGETS, design.widget);
  if (!Cls) throw new Error(`Wrench: no widget class ${design.widget}.`);
  const desc = GENERATED_CLASSES.get(design.widget) as ClassDesc | undefined;
  if (!desc) throw new Error(`Wrench: no generated class for ${design.widget}.`);
  const own = wrenchRows(design);
  /** A keyed slot's making (a TabbedPane's pages), if it has one. */
  const keyedVia = design.slots
    .map((s) => s.via)
    .find((via): via is Extract<typeof via, { kind: "keyed" }> => via.kind === "keyed");
  const rows = new Map<string, DesignRow>(design.rows.map((row) => [row.key, row]));
  const rowSpec = (row: DesignRow): PropSpec => {
    const base = {
      key: row.key,
      label: row.label,
      description: row.description,
      ...(row.exclusive === "container"
        ? { exclusive: "container" as const }
        : row.exclusive === "form"
          ? { exclusive: true as const }
          : {}),
    };
    switch (row.kind) {
      case "number":
        return {
          ...base,
          kind: "number",
          ...(row.min !== undefined ? { min: row.min } : {}),
          ...(row.max !== undefined ? { max: row.max } : {}),
          ...(row.step !== undefined ? { step: row.step } : {}),
        };
      case "enum":
        return { ...base, kind: "enum", options: row.options ?? [] };
      case "color":
        return { ...base, kind: "color", theme: row.theme === true };
      default:
        return { ...base, kind: row.kind };
    }
  };
  const props = [...own.map((r) => r.spec), ...design.rows.map(rowSpec)].sort((a, b) =>
    a.label.localeCompare(b.label),
  );
  const events: EventSpec[] = design.events.map((e) => ({
    name: e.name,
    // A new handler's stub declares `e` when the event carries something
    // a handler reads (a key, the pointer, a value); a click's press is
    // rarely wanted, so button1_Click() stays bare.
    params: e.sample !== "PressSample" && sampleCarries(e.sample) ? ["e"] : [],
    description: e.description,
  }));
  const kindOf = new Map(props.map((p) => [p.key, p.kind]));
  const ownKeys = new Set(own.map((r) => r.spec.key));
  const defaultProps = (name: string): Record<string, PropValue> => {
    const out: Record<string, PropValue> = {};
    for (const r of own) if (r.default !== undefined) out[r.spec.key] = r.default;
    for (const row of design.rows)
      if (!row.derived) out[row.key] = designDefault(row.default, name);
    return out;
  };
  const derivedRows = design.rows.filter((row) => row.derived);
  /** Each derived row's value, keyed by the other rows it was read from. */
  const derivedCache = new Map<string, Record<string, PropValue>>();
  /** What every row reads on a control holding `props`: a derived row's
   *  default is its reader's answer on a widget built from the OTHER rows
   *  (a Button's look and glyph decide its padding), so it is probed. */
  const propDefaults = (
    props: Readonly<Record<string, PropValue>>,
    name: string,
  ): Record<string, PropValue> => {
    const out = defaultProps(name);
    if (!derivedRows.length) return out;
    const others: Record<string, PropValue> = {};
    for (const key of Object.keys(props).sort())
      if (!derivedRows.some((row) => row.key === key)) others[key] = props[key];
    const cacheKey = JSON.stringify(others);
    let found = derivedCache.get(cacheKey);
    if (!found) {
      found = {};
      const probe = build("design", others);
      for (const row of derivedRows) found[row.key] = probe.get(row.key);
      probe.dispose();
      if (derivedCache.size >= 256) derivedCache.clear();
      derivedCache.set(cacheKey, found);
    }
    return { ...out, ...found };
  };
  /** The control over `widget`, applying `props` (stored values). */
  const control = (
    widget: Widget,
    mode: ControlMode,
    props: Readonly<Record<string, PropValue>>,
    context?: BuildContext,
  ): AnyControlInstance => {
    if (mode === "design") setWidgetDesignMode(widget, true);
    placed(widget);
    if (widget instanceof Radio)
      widget.group(
        mode === "run"
          ? (context?.group ?? "wrench-form")
          : `wrench-design-${Math.random().toString(36).slice(2, 10)}`,
      );
    const values: Record<string, PropValue> = {};
    const methods = widget as unknown as Record<string, ((...a: unknown[]) => unknown) | undefined>;
    const read = (row: DesignRow): PropValue =>
      stored(defined(methods[row.reader], "methods[row.reader] must exist").call(widget));
    /** A widget member that is not a Properties row (a list's selectedIndex):
     *  its fluent setter and `get`/`is` reader, when it has them. */
    const accessor = (key: string) => {
      if (ownKeys.has(key)) return null;
      const stem = key[0].toUpperCase() + key.slice(1);
      const set = methods[key];
      const get = methods[`get${stem}`] ?? methods[`is${stem}`];
      return typeof set === "function" && typeof get === "function" ? { set, get } : null;
    };
    const call = (row: DesignRow, value: PropValue) => {
      const setter = (widget as unknown as Record<string, (v: unknown) => unknown>)[row.setter];
      setter.call(widget, live(kindOf.get(row.key) ?? "text", value));
    };
    const put = (key: string, value: PropValue) => {
      const row = rows.get(key);
      // The designer always shows a control, and never drags or takes drops:
      // Visible, Draggable and AllowDrop are for run time.
      if (mode === "design" && RUN_ONLY.has(key)) values[key] = value;
      else if (row) call(row, value);
      else {
        const member = accessor(key);
        if (member) member.set.call(widget, value);
        else values[key] = value;
      }
    };
    // A row already at the widget's own value is left alone (setting a
    // native button's "middle" explicitly would change how it lays out). The
    // designer replays every stored row, defaults included, on each edit.
    // A value the control keeps itself (Visible in the designer) is not
    // what the widget reads back, so it is always put.
    const unchanged = (key: string, value: PropValue) => {
      const row = rows.get(key);
      // A derived row's value was set on purpose (even one equal to what the
      // widget reads now): a later look or glyph must not take it back.
      if (!row || row.derived || key in values || (mode === "design" && RUN_ONLY.has(key)))
        return false;
      return read(row) === value;
    };
    // A stored value its setter refuses (a hand-edited file, an older save, a
    // mobile override) leaves that row at the widget's own value; the rest of
    // the control, and so the form, still builds.
    for (const [key, value] of Object.entries(props)) {
      if (unchanged(key, value)) continue;
      try {
        put(key, value);
      } catch (error) {
        warnRefused(design.widget, key, value, error);
      }
    }
    if (mode === "design") designOutline(widget);
    const states = stateStyles(widget, String(props.name ?? "?"));
    const handle = wrapWidget.wrap(widget);
    return {
      widget,
      set:
        mode === "design"
          ? (key, value) => {
              if (unchanged(key, value)) return;
              put(key, value);
              designOutline(widget);
            }
          : put,
      setStates: states.set,
      previewState: states.preview,
      get(key) {
        const row = rows.get(key);
        if (!row && !(key in values)) {
          const member = accessor(key);
          if (member) return stored(member.get.call(widget));
        }
        if (!row || key in values) return values[key] ?? null;
        return read(row);
      },
      on(event, fire, caller) {
        subscribeHostEvent(handle, event, fire, caller);
      },
      focus: () => {
        widget.focus();
      },
      focusTarget: () => widget,
      press: () => {
        if (widget.isEnabled()) widget.activate();
      },
      dispose: () => {
        widget.dispose();
      },
    };
  };
  /** A fresh container a form's controls go in: placed children sit in it
   *  at Left/Top, clipped to it. A constructor's slot (and a keyed page) is
   *  one of the widget's own parts (a split's pane, a flex child): it takes
   *  the room the widget gives it, and the other pane grows. A setter's is
   *  content the widget puts in a box it sizes itself (an Artboard's
   *  surface, a block box): it fills that box. */
  const slotBox = (part: boolean) => {
    const box = new Box().relative().overflow("hidden");
    if (part) box.grow().minW(0).minH(0);
    else box.widthSizing("fill").heightSizing("fill");
    return box;
  };
  /** `slot(name)` over `widget`: the slots `made` already holds, a
   *  constructor slot the widget keeps in its field of that name (a SplitView
   *  built in code: `paneA`), and a setter's or keyed slot made the first
   *  time it is asked for (a TabbedPane's page: its names are a property's
   *  values, which may change). */
  const slotsOf = (widget: Widget, made: Map<string, Widget>) => {
    const members = widget as unknown as Record<string, unknown>;
    const call = (member: string, args: unknown[]) =>
      (members[member] as (...a: unknown[]) => unknown).apply(widget, args);
    return (name: string): Widget | null => {
      const known = made.get(name);
      if (known) return known;
      const named = design.slots.find((s) => s.name === name && s.via.kind !== "keyed");
      if (named?.via.kind === "constructor") {
        const field = members[named.via.param];
        if (!(field instanceof Toolkit.Widget)) return null;
        // Placed children sit at Left/Top in it.
        made.set(name, field.relative());
        return field;
      }
      const box = slotBox(named?.via.kind !== "setter");
      if (named?.via.kind === "setter") call(named.via.member, [box]);
      else if (keyedVia && name !== "") {
        const args: unknown[] = [];
        args[keyedVia.keyIndex] = name;
        args[keyedVia.widgetIndex] = box;
        call(keyedVia.member, args);
      } else return null;
      made.set(name, box);
      return box;
    };
  };
  const build = (
    mode: ControlMode,
    props: Readonly<Record<string, PropValue>>,
    context?: BuildContext,
  ): AnyControlInstance => {
    if (!design.slots.length) return control(new Cls(), mode, props, context);
    // Each constructor and setter slot (`@wren-slot`) gets a fresh container.
    const made = new Map<string, Widget>();
    const args: (Widget | undefined)[] = [];
    for (const s of design.slots)
      if (s.via.kind === "constructor") {
        const box = slotBox(true);
        made.set(s.name, box);
        args[s.via.index] = box;
      }
    const widget = new (Cls as new (...a: (Widget | undefined)[]) => Widget)(...args);
    const slot = slotsOf(widget, made);
    for (const s of design.slots) if (s.via.kind === "setter") slot(s.name);
    return { ...control(widget, mode, props, context), slot };
  };
  /** Each row's value on a widget built from nothing, and how such a widget
   *  sits on a form: a stored row already at that value is not emitted, as
   *  put() leaves it alone. Read once, on first use. */
  let fresh: {
    readonly values: Map<string, PropValue>;
    readonly calls: readonly FluentCall[];
  } | null = null;
  const freshWidget = () => {
    if (fresh) return fresh;
    const probe = build("run", {});
    const methods = probe.widget as unknown as Record<string, () => unknown>;
    fresh = {
      values: new Map(
        design.rows.map((row) => [row.key, stored(methods[row.reader].call(probe.widget))]),
      ),
      calls: placedCalls(probe.widget),
    };
    probe.dispose();
    return fresh;
  };
  /** A setter's one parameter as its Wren binding declares it (the class's
   *  own method, else an ancestor's), or null when it has none. */
  const bindingParam = (member: string): [string, WrenType] | null => {
    for (let c: ClassDesc | null = desc; c; c = c.extends) {
      const m = propertyAt(c.methods, member);
      if (!m) continue;
      const entries = Object.entries(m.params);
      return entries.length === 1 ? (entries[0] as [string, WrenType]) : null;
    }
    return null;
  };
  /** Whether stored value `v` of a row of `kind` passes the check the
   *  generated Wren setter makes first (its `Ensure`): what the emitted
   *  source passes it is the value's literal, a list of its lines, or
   *  Color.parse's answer (null for text that is no colour). */
  const fitsBinding = (member: string, kind: PropSpec["kind"], v: PropValue): unknown => {
    const param = bindingParam(member);
    if (!param) return null;
    const [name, type] = param;
    let wire: unknown = v;
    if (kind === "font") return null;
    if (kind === "color") {
      if (v === null || live(kind, v) !== null) return null;
      wire = null;
    } else if (kind === "list") wire = live(kind, v);
    try {
      validateArgs({ args: { [name]: type } }, { [name]: wire }, `${design.widget}.${member}`);
      return null;
    } catch (error) {
      return error;
    }
  };
  const sourceCalls = (
    props: Readonly<Record<string, PropValue>>,
    names: { readonly color: string; readonly font: string },
  ): string[] => {
    const { values, calls } = freshWidget();
    const out = calls.map(([member, ...args]) => `.${member}(${args.map(wrenLiteral).join(", ")})`);
    const value = (kind: PropSpec["kind"], v: PropValue): string => {
      if (v === null) return "null";
      if (kind === "color") return `${names.color}.parse(${wrenString(String(v))})`;
      if (kind === "font")
        return `(${names.font}.parse(${wrenString(String(v))}) || ${names.font}.parse("default 14px"))`;
      if (kind === "list") return wrenLiteral(String(v) === "" ? [] : String(v).split("\n"));
      return wrenLiteral(v);
    };
    const proto = Cls.prototype as unknown as Record<string, unknown>;
    // The stored values are tried, in order, on a widget of this control's
    // own (a list's selectedIndex needs its options first), as put() sets
    // them: a value its Wren setter's check or its TypeScript setter would
    // refuse (a hand-edited file, an older save) is left out with a warning,
    // so the rest of the control, and the form, still builds.
    const tried: { checker: AnyControlInstance | null } = { checker: null };
    const accepts = (key: string, member: string, kind: PropSpec["kind"], v: PropValue) => {
      const wrong = fitsBinding(member, kind, v);
      if (wrong !== null) {
        warnRefused(design.widget, key, v, wrong);
        return false;
      }
      const checker = (tried.checker ??= build("run", {}));
      const setter = (checker.widget as unknown as Record<string, (v: unknown) => unknown>)[member];
      try {
        setter.call(checker.widget, live(kind, v));
        return true;
      } catch (error) {
        warnRefused(design.widget, key, v, error);
        return false;
      }
    };
    try {
      for (const [key, v] of Object.entries(props)) emitRow(key, v);
    } finally {
      tried.checker?.dispose();
    }
    return out;
    function emitRow(key: string, v: PropValue): void {
      if (ownKeys.has(key)) return;
      const row = rows.get(key);
      if (row) {
        // A derived row was set on purpose and is always applied.
        if (!row.derived && values.get(key) === v) return;
        const kind = kindOf.get(key) ?? "text";
        if (!accepts(key, row.setter, kind, v)) return;
        out.push(`.${row.setter}(${value(kind, v)})`);
        return;
      }
      // A widget member that is not a Properties row (a list's
      // selectedIndex): its fluent setter, when it has a reader too.
      const stem = key[0].toUpperCase() + key.slice(1);
      if (
        /^[a-z][A-Za-z0-9]*$/.test(key) &&
        typeof proto[key] === "function" &&
        (typeof proto[`get${stem}`] === "function" || typeof proto[`is${stem}`] === "function") &&
        accepts(key, key, "text", v)
      )
        out.push(`.${key}(${wrenLiteral(v)})`);
    }
  };
  /** A widget a form's Wren built, as a running control: reads and sets go
   *  to it; Wrench's own rows (its group, its sizing) are the stored ones. */
  const observe = (
    widget: Widget,
    props: Readonly<Record<string, PropValue>>,
  ): AnyControlInstance => {
    const values: Record<string, PropValue> = {};
    for (const r of own) {
      const v = props[r.spec.key] ?? r.default;
      if (v !== undefined) values[r.spec.key] = v;
    }
    const methods = widget as unknown as Record<string, ((...a: unknown[]) => unknown) | undefined>;
    const handle = wrapWidget.wrap(widget);
    return {
      widget,
      set(key, value) {
        const row = rows.get(key);
        if (row)
          return void defined(methods[row.setter], "methods[row.setter] must exist").call(
            widget,
            live(kindOf.get(key) ?? "text", value),
          );
        // A widget member that is not a Properties row (a list's
        // selectedIndex), as put() sets one.
        const stem = key[0].toUpperCase() + key.slice(1);
        const setter = methods[key];
        if (
          !ownKeys.has(key) &&
          typeof setter === "function" &&
          (typeof methods[`get${stem}`] === "function" ||
            typeof methods[`is${stem}`] === "function")
        )
          setter.call(widget, value);
        else values[key] = value;
      },
      setStates: stateStyles(widget, String(props.name ?? "?")).set,
      previewState: () => {},
      get(key) {
        const row = rows.get(key);
        if (row && !(key in values))
          return stored(
            defined(methods[row.reader], "methods[row.reader] must exist").call(widget),
          );
        if (!row && !(key in values)) {
          const stem = key[0].toUpperCase() + key.slice(1);
          const get = methods[`get${stem}`] ?? methods[`is${stem}`];
          if (typeof get === "function") return stored(get.call(widget));
        }
        return values[key] ?? null;
      },
      on(event, fire, caller) {
        subscribeHostEvent(handle, event, fire, caller);
      },
      focus: () => {
        widget.focus();
      },
      focusTarget: () => widget,
      press: () => {
        if (widget.isEnabled()) widget.activate();
      },
      dispose: () => {
        widget.dispose();
      },
    };
  };
  const adopt = (widget: Widget, context?: BuildContext): AnyControlInstance => {
    const own: Record<string, PropValue> = {};
    for (const r of wrenchRows(design)) if (r.default !== undefined) own[r.spec.key] = r.default;
    const instance = control(widget, "run", own, context);
    // A widget built in code (SplitView.new()) holds the form's controls in
    // its slots as a designed one does.
    return design.slots.length ? { ...instance, slot: slotsOf(widget, new Map()) } : instance;
  };
  return {
    type: design.widget,
    desc,
    design,
    label: design.widget,
    icon: design.icon,
    namePrefix: design.widget,
    defaultSize: design.size,
    minSize: design.min,
    props,
    events,
    ...(design.container ? { container: true } : {}),
    ...(design.flow ? { flow: design.flow.direction } : {}),
    ...(design.flow?.own ? { ownFlow: true } : {}),
    ...(design.slots.some((s) => s.via.kind !== "keyed")
      ? {
          slots: design.slots
            .filter((s) => s.via.kind !== "keyed")
            .map((s) => ({ name: s.name, label: s.label })),
        }
      : {}),
    ...(keyedVia ? { slotList: keyedVia.list } : {}),
    ...(design.widget === REPEATER_TYPE ? { repeats: true as const } : {}),
    defaultProps,
    propDefaults,
    build,
    adopt,
    observe,
    sourceCalls,
    sampleOf: (event) => design.events.find((e) => e.name === event)?.sample ?? null,
  };
}

/** A design default: a stored value, or the control's name (`NAME`). */
function designDefault(value: DesignRow["default"], name: string): PropValue {
  return typeof value === "object" && value !== null ? name : (value as DesignValue);
}

/** Whether an event's sample class carries anything (a handler stub then
 *  declares `e`). */
function sampleCarries(sample: string): boolean {
  const desc = GENERATED_CLASSES.get(sample) as { fields?: object; allFields?: object } | undefined;
  const fields = desc?.allFields ?? desc?.fields;
  return fields === undefined || Object.keys(fields).length > 0;
}
