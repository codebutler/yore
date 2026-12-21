import { valueText } from "../../value-text.ts";
import { defined } from "../../invariants.ts";
import { propertyAt } from "../../../std/record.ts";
import { CONTAINER_DESIGN } from "./catalog.ts";
import { controlMetadata, wrenchRows } from "./metadata.ts";
// The one generic control (plan 2026-09-25-wrench-g1.md § G1.3c-2b): a
// Wrench control IS a toolkit widget. Its type comes from the widget's
// generated designer metadata (`@wren-control`, `@wren-design`), and `build`
// makes the widget and applies each stored row through the row's fluent
// setter; `get` reads it back through the row's reader, so a value the user
// changed (typed, ticked, picked) is live. Wrench adds only what is the
// designer's own: its rows (WRENCH_ROWS below), where a widget sits on a
// fixed-size form (the widget's `@wren-placed` calls), and the keys it
// replays after a held KeyDown (run-bridge's M1.7).

import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { setWidgetDesignMode, setWidgetDesignRows } from "../../../gui/internal/widgets/widget.ts";
import * as Toolkit from "../../../gui/toolkit.ts";
import { Color, foregroundColor, type Widget } from "../../../gui/toolkit.ts";
import { Font } from "../../../std/font.ts";
import { Insets } from "../../../std/insets.ts";
import { storage } from "../../../system/prefs/app-state.ts";
import { validateArgs } from "../../../system/scripting/dictionary.ts";
import type { ClassDesc } from "../../bindings/define.ts";
import type { DesignRow, DesignerControl } from "../../bindings/designer.ts";
import { subscribeHostEvent } from "../../bindings/dispatch.ts";
import type { WrenType } from "../../bindings/types.ts";
import { DESIGNER_CONTROLS } from "../../generated/designer/index.ts";
import { wrapWidget } from "../../generated/gui/toolkit/host.ts";
import {
  generatedBindingsSource,
  type GeneratedBindingsSource,
} from "../../generated-bindings-source.ts";
import { sketchRows } from "../spec-model.ts";
import { SIZING_KEY } from "../layout.ts";
import { wrenLiteral, wrenString } from "../wren-literal.ts";
import { stateStyles } from "./state-styles.ts";
import type {
  AnyControlInstance,
  BuildContext,
  ControlMode,
  ControlType,
  EventSpec,
  PropSpec,
  PropValue,
} from "./types.ts";

/** Rows the designer keeps but does not apply: what they do is run-time
 *  behaviour. */
const RUN_ONLY: ReadonlySet<string> = new Set(["visible", "draggable", "allowDrop", "dropFilter"]);

/** Rows the designer keeps but does not apply to the widget: the design
 *  surface's wrapper around it is sized by them, and the widget fills the
 *  wrapper (a Fill widget would otherwise hold its wrapper open at its
 *  content's width). */
const SURFACE_SIZED: ReadonlySet<string> = new Set([SIZING_KEY.width, SIZING_KEY.height]);

/** Every control's widget class, found in the toolkit by the name the
 *  generator gave it (every public widget is a control, G1.5). */
const WIDGETS: Readonly<Record<string, new () => Widget>> = Object.fromEntries(
  DESIGNER_CONTROLS.flatMap((design) => {
    const cls = (Toolkit as Record<string, unknown>)[design.widget];
    return typeof cls === "function" ? [[design.widget, cls as new () => Widget]] : [];
  }),
);

/** A fresh widget of the plain container (`@wren-role container`): the box
 *  the designer puts placed controls in when a control gives them a slot. */
export function containerWidget(): Widget {
  const Container = defined(
    WIDGETS[CONTAINER_DESIGN.widget],
    "required WIDGETS[CONTAINER_DESIGN.widget]",
  );
  return new Container();
}

/** The design type of a widget a program made (`Button.new()`): the most
 *  specific designer class it is an instance of, or null. */
export function designTypeOf(widget: Widget): string | null {
  let best: string | null = null;
  for (const [name, cls] of Object.entries(WIDGETS)) {
    if (!(widget instanceof cls)) continue;
    // A subclass (TextArea of a text control) is the more specific match.
    if (best === null || cls.prototype instanceof defined(WIDGETS[best], "required WIDGETS[best]"))
      best = name;
  }
  return best;
}

/** A stored value as its row's setter takes it. */
function live(kind: PropSpec["kind"], value: PropValue): unknown {
  if (value === null) return null;
  if (kind === "color") return Color.parse(String(value));
  if (kind === "font") return Font.parse(String(value)) ?? Font.parse("default 14px");
  if (kind === "insets") return Insets.parse(String(value));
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

// ── A widget on a form ─────────────────────────────────────────────────────

/** One fluent call: a member and its arguments. */
type FluentCall = readonly [string, ...(string | number)[]];

/** Applies a control's `@wren-placed` calls (designer metadata `placed`):
 *  how its widget sits in a fixed-size box on a form, where its own defaults
 *  would do differently in a flowing layout (a Button's dialog min-width, a
 *  caption that would wrap past its box). The designer applies them to the
 *  widgets it builds, and a running form's Wren emits them (`sourceCalls`). */
function placed(widget: Widget, calls: readonly FluentCall[]): void {
  const methods = widget as unknown as Record<string, (...a: unknown[]) => unknown>;
  for (const [member, ...args] of calls)
    defined(methods[member], "required methods[member]").apply(widget, args);
}

/** What would be invisible in the designer is outlined dashed so it can be
 *  found and grabbed. A control that declares `@wren-design-outline` shows
 *  itself while its reader answers something truthy (a Box's border, an
 *  Image's picture; VB6 outlines an empty Image the same way). A placed
 *  container (`@wren-container`) whose children sit where they were put
 *  also shows itself by anything it paints, its children or a background
 *  included; one that lays them out (a row, a column, a grid) shows itself
 *  only by its reader. Any other control is outlined when it paints nothing
 *  of its own (a Spacer). An outline takes no space, so the layout is the
 *  running form's. */
function designOutline(widget: Widget, design: DesignerControl): void {
  const state = widgetKernel(widget).state;
  // No recipe face, border, background, text or children.
  const paintsNothing = (): boolean =>
    (state.paint.recipe ?? "plain") === "plain" &&
    !state.paint.border &&
    !state.paint.background &&
    widget.getText() === "" &&
    widget.childNodes.length === 0;
  const reader = design.designOutline;
  let invisible: boolean;
  if (reader === undefined) invisible = paintsNothing();
  else {
    const shown = Boolean(
      defined(
        (widget as unknown as Record<string, () => unknown>)[reader],
        "required (widget as unknown as Record<string, () => unknown>)[reader]",
      ).call(widget),
    );
    const placesFreely = design.container === "place" && (state.layout.mode ?? "block") === "block";
    invisible = !shown && (!placesFreely || paintsNothing());
  }
  if (invisible) widget.outline(foregroundColor(0.35), 1, -1, "dashed");
  else widget.noOutline();
}

/** Every generated class the realm's bindings source serves, by name: a
 *  widget's may be in any module of the toolkit's (`gui/toolkit`,
 *  `gui/bars`, `gui/lists`…). A packaged program's source serves only the
 *  modules it carries, which hold every control its forms use. */
const classesBySource = new WeakMap<GeneratedBindingsSource, Map<string, unknown>>();
function generatedClass(name: string): unknown {
  const source = generatedBindingsSource();
  let classes = classesBySource.get(source);
  if (!classes) {
    classes = new Map(
      source.generated.flatMap((m) =>
        m.descriptors.flatMap((d) => (d.kind === "topic" ? [] : [[d.name, d] as const])),
      ),
    );
    classesBySource.set(source, classes);
  }
  return classes.get(name);
}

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

/** A control type for one widget's designer metadata. Its widget class and
 *  generated class are found by the design's name; a test hands in a
 *  fixture class under another name to show nothing here reads the name. */
export function widgetControlType(
  design: DesignerControl,
  Cls: (new () => Widget) | undefined = WIDGETS[design.widget],
  desc: ClassDesc | undefined = generatedClass(design.widget) as ClassDesc | undefined,
): ControlType {
  if (!Cls) throw new Error(`Wrench: no widget class ${design.widget}.`);
  if (!desc)
    throw new Error(
      `Wrench: no generated class for ${design.widget} in ${generatedBindingsSource().name}.`,
    );
  const own = wrenchRows(design);
  const placedCalls: readonly FluentCall[] = design.placed ?? [];
  /** A keyed slot's making (a TabbedPane's pages), if it has one. */
  const keyedVia = design.slots
    .map((s) => s.via)
    .find((via): via is Extract<typeof via, { kind: "keyed" }> => via.kind === "keyed");
  /** How its columns take designed cells (`@wren-cells`), if they do. */
  const cellsVia = design.slots
    .map((s) => s.via)
    .find((via): via is Extract<typeof via, { kind: "cells" }> => via.kind === "cells");
  const rows = new Map<string, DesignRow>(design.rows.map((row) => [row.key, row]));
  const metadata = controlMetadata(design);
  const { props, defaultProps } = metadata;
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
    for (const [key, value] of Object.entries(props).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    ))
      if (!derivedRows.some((row) => row.key === key)) others[key] = value;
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
    placed(widget, placedCalls);
    // One of a set of exclusive options (`@wren-exclusive-group`): its
    // form's set at run time; in the designer a set of its own, so placing
    // one never turns another off.
    if (design.exclusiveGroup !== undefined)
      defined(
        (widget as unknown as Record<string, (name: string) => unknown>)[design.exclusiveGroup],
        `required the @wren-exclusive-group method ${design.exclusiveGroup}`,
      ).call(
        widget,
        mode === "run"
          ? (context?.group ?? "wrench-form")
          : `wrench-design-${Math.random().toString(36).slice(2, 10)}`,
      );
    const values: Record<string, PropValue> = {};
    const methods = widget as unknown as Record<string, ((...a: unknown[]) => unknown) | undefined>;
    // In a designer, the cells the widget asks for (its shown rows' template
    // columns), by row key and column, and what fills them (designCells).
    const cells = new Map<string, Map<string, Widget>>();
    let sketchKeys: readonly string[] = [];
    let fillCell: ((column: string, index: number, cell: Widget) => void) | null = null;
    if (mode === "design" && cellsVia) {
      type CellRequest = { readonly key: string; readonly column: string; readonly cell: Widget };
      defined(methods[cellsVia.needed], `required the @wren-cells hook ${cellsVia.needed}`).call(
        widget,
        (e: CellRequest) => {
          let row = cells.get(e.key);
          if (!row) cells.set(e.key, (row = new Map()));
          row.set(e.column, e.cell);
          fillCell?.(e.column, sketchKeys.indexOf(e.key), e.cell);
        },
      );
      defined(
        methods[cellsVia.released],
        `required the @wren-cells hook ${cellsVia.released}`,
      ).call(widget, (e: CellRequest) => {
        cells.get(e.key)?.delete(e.column);
        // What the designer put in it is the designer's (the template's
        // slot box outlives any one row): the cell goes alone.
        e.cell.replaceChildren([]);
        e.cell.dispose();
      });
    }
    const read = (row: DesignRow): PropValue =>
      stored(defined(methods[row.reader], "methods[row.reader] must exist").call(widget));
    /** A widget member that is not a Properties row (a list's selectedIndex):
     *  its fluent setter and `get`/`is` reader, when it has them. */
    const accessor = (key: string) => {
      if (ownKeys.has(key)) return null;
      const stem = defined(key[0], "required key[0]").toUpperCase() + key.slice(1);
      const set = methods[key];
      const get = methods[`get${stem}`] ?? methods[`is${stem}`];
      return typeof set === "function" && typeof get === "function" ? { set, get } : null;
    };
    const call = (row: DesignRow, value: PropValue) => {
      const setter = (widget as unknown as Record<string, (v: unknown) => unknown>)[row.setter];
      defined(setter, "required setter").call(widget, live(kindOf.get(row.key) ?? "text", value));
    };
    /** The rows put on this widget: a later value equal to a fresh
     *  widget's own is then put too (it moves the widget back). */
    const putKeys = new Set<string>();
    const put = (key: string, value: PropValue) => {
      putKeys.add(key);
      const row = rows.get(key);
      // The designer always shows a control, and never drags or takes drops:
      // Visible, Draggable and AllowDrop are for run time.
      if (mode === "design" && (RUN_ONLY.has(key) || SURFACE_SIZED.has(key))) values[key] = value;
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
      if (
        !row ||
        row.derived ||
        key in values ||
        (mode === "design" && (RUN_ONLY.has(key) || SURFACE_SIZED.has(key)))
      )
        return false;
      if (read(row) === value) return true;
      // A value at what a widget built from nothing reads, never put on this
      // one, is left alone as the run's source leaves it out (sourceCalls):
      // the widget may have moved off that default since by itself (a list
      // whose rows are a template takes its window's text size), and the
      // designer draws what the run draws.
      return !putKeys.has(key) && freshWidget().values.get(key) === value;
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
    if (mode === "design") designOutline(widget, design);
    const states = stateStyles(widget, String(props.name ?? "?"));
    const handle = wrapWidget.wrap(widget);
    return {
      widget,
      set:
        mode === "design"
          ? (key, value) => {
              if (unchanged(key, value)) return;
              put(key, value);
              designOutline(widget, design);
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
      ...(mode === "design" && design.template
        ? {
            designRows: (rows) => {
              setWidgetDesignRows(widget, rows);
            },
          }
        : {}),
      ...(mode === "design" && (design.specs?.length || design.rowValues)
        ? {
            designSpecs: (specs, itemsBound) => {
              for (const spec of design.specs ?? []) {
                const value = specs?.[spec.key];
                if (value !== undefined)
                  defined(methods[spec.member], "required methods[spec.member]").call(
                    widget,
                    value,
                  );
              }
              const sketch = sketchRows(design, specs, itemsBound);
              sketchKeys = (sketch ?? []).map((r) => String(r.id));
              if (design.rowValues && sketch)
                defined(
                  methods[design.rowValues.setter],
                  "required methods[design.rowValues.setter]",
                ).call(widget, sketch);
            },
          }
        : {}),
      ...(mode === "design" && cellsVia
        ? {
            designCells: (fill: ((column: string, index: number, cell: Widget) => void) | null) => {
              fillCell = fill;
              if (fill)
                for (const [key, row] of cells)
                  for (const [column, cell] of row) fill(column, sketchKeys.indexOf(key), cell);
            },
          }
        : {}),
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
    const box = containerWidget().relative().overflow("hidden");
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
      if (cellsVia) {
        if (name === "") return null;
        // A template column's cell (`@wren-cells`): a box the designer puts
        // in the column's first sketched cell (designCells), as wide as the
        // column; its height is the template's.
        const cell = containerWidget()
          .relative()
          .widthSizing(Toolkit.Sizing.fill({ min: 0 }));
        made.set(name, cell);
        return cell;
      }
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
        design.rows.map((row) => [
          row.key,
          stored(defined(methods[row.reader], "required methods[row.reader]").call(probe.widget)),
        ]),
      ),
      calls: placedCalls,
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
    if (kind === "font" || kind === "insets") return null;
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
    names: { readonly color: string; readonly font: string; readonly insets: string },
  ): string[] => {
    const { values, calls } = freshWidget();
    const out = calls.map(([member, ...args]) => `.${member}(${args.map(wrenLiteral).join(", ")})`);
    const value = (kind: PropSpec["kind"], v: PropValue): string => {
      if (v === null) return "null";
      if (kind === "color") return `${names.color}.parse(${wrenString(String(v))})`;
      if (kind === "font")
        return `(${names.font}.parse(${wrenString(String(v))}) || ${names.font}.parse("default 14px"))`;
      if (kind === "insets") return `${names.insets}.parse(${wrenString(String(v))})`;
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
        defined(setter, "required setter").call(checker.widget, live(kind, v));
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
      const stem = defined(key[0], "required key[0]").toUpperCase() + key.slice(1);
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
        const stem = defined(key[0], "required key[0]").toUpperCase() + key.slice(1);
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
          const stem = defined(key[0], "required key[0]").toUpperCase() + key.slice(1);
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
    ...metadata,
    desc,
    events,
    propDefaults,
    build,
    adopt,
    observe,
    sourceCalls,
    sampleOf: (event) => design.events.find((e) => e.name === event)?.sample ?? null,
  };
}

/** Whether an event's sample class carries anything (a handler stub then
 *  declares `e`). */
function sampleCarries(sample: string): boolean {
  const desc = generatedClass(sample) as { fields?: object; allFields?: object } | undefined;
  const fields = desc?.allFields ?? desc?.fields;
  return fields === undefined || Object.keys(fields).length > 0;
}
