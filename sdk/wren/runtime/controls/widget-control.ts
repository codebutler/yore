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
  type KeyStrokeSample,
  type Widget,
  markdown,
  Text,
  Select,
} from "../../../gui/toolkit.ts";
import * as Toolkit from "../../../gui/toolkit.ts";
import { storage } from "../../../system/prefs/app-state.ts";
import { literalCaption } from "../../../gui/internal/mnemonic.ts";
import { DESIGNER_CONTROLS } from "../../generated/designer/index.ts";
import { Font } from "../../../std/font.ts";
import { subscribeHostEvent } from "../../bindings/dispatch.ts";
import type { ClassDesc } from "../../bindings/define.ts";
import type { DesignRow, DesignValue, DesignerControl } from "../../bindings/designer.ts";
import { wrapWidget } from "../../generated/gui/toolkit/host.ts";
import { GENERATED_MODULES } from "../../generated/index.ts";
import { applyTextKey, textKeyDefault } from "./text-keys.ts";
import { stateStyles } from "./state-styles.ts";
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
    if (best === null || cls.prototype instanceof WIDGETS[best]!) best = name;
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
  return String(value);
}

// ── Wrench's own rows ──────────────────────────────────────────────────────
// What the designer knows about a control that the widget does not: its
// name, where it is and how it sizes (the form places it), its Tab order,
// the set it belongs to, drag and drop (runtime-routed until the toolkit
// has a drag), and a Button's Default/Cancel (the form's Enter and Escape).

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

/** A Button's form-wide switches. */
const BUTTON: readonly WrenchRow[] = [
  {
    spec: {
      key: "default",
      label: "Default",
      kind: "boolean",
      exclusive: true,
      description:
        "Whether Enter clicks this button at run time (unless another button has the focus). One per form.",
    },
    default: false,
  },
  {
    spec: {
      key: "cancel",
      label: "Cancel",
      kind: "boolean",
      exclusive: true,
      description: "Whether Escape clicks this button at run time. One per form.",
    },
    default: false,
  },
];

const LABEL: readonly WrenchRow[] = [
  {
    spec: {
      key: "format",
      label: "Format",
      kind: "enum",
      options: [
        { value: "plain", label: "Plain" },
        { value: "markdown", label: "Markdown" },
      ],
      description:
        "How the Text is read. Plain shows it as written; Markdown formats it (**bold**, *italic*, `code`, links) and has no access key, so UseMnemonic does not apply. Code that sets text at run time formats it itself: text1.text = StyledText.markdown(s).",
    },
    default: "plain",
  },
  {
    spec: {
      key: "useMnemonic",
      label: "UseMnemonic",
      kind: "boolean",
      description:
        "Whether an & in the text marks an access key that moves the focus to the next control in Tab order. Off shows every & as written.",
    },
    default: true,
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
    ...(design.widget === "Button" ? BUTTON : []),
    ...(design.widget === "Text" ? LABEL : []),
    ...(design.widget === REPEATER_TYPE ? REPEATER : []),
    ...(design.widget === "DataTable" ? DATA_TABLE : []),
  ];
}

// ── A widget on a form ─────────────────────────────────────────────────────

/** How a widget sits in a fixed-size box on a form: what its own defaults
 *  would do differently in a flowing layout (a Button's dialog min-width,
 *  a caption that would wrap past its box). */
function placed(widget: Widget): void {
  if (widget instanceof Button) widget.minW(0).minH(0).overflow("hidden").nowrap();
  else if (widget instanceof Checkbox || widget instanceof Radio)
    widget.overflow("hidden").nowrap();
  else if (widget instanceof Text) widget.overflow("hidden").preWrap().lineHeight(1.2);
  else if (widget instanceof Select || widget instanceof Input) widget.minW(0);
  else if (widget instanceof TextArea) widget.minH(0).resizable("none");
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

/** Space, and Enter too when `enter` (a Button), with no modifier held. */
function pressKey(sample: KeyStrokeSample, enter: boolean): boolean {
  if (sample.ctrl || sample.meta || sample.alt) return false;
  return sample.key === " " || (enter && sample.key === "Enter");
}

/** What a widget does with a key Wrench held for a KeyDown handler, and
 *  doing it afterwards (M1.7). */
function keyReplay(
  widget: Widget,
): Pick<AnyControlInstance, "keyDefault" | "applyKey"> | Record<string, never> {
  const press = () => {
    if (!widget.isEnabled()) return;
    widget.focus();
    widget.activate();
  };
  if (widget instanceof Button)
    return {
      keyDefault: (sample) => (pressKey(sample, true) ? "replay" : "none"),
      applyKey: press,
    };
  if (widget instanceof Checkbox || widget instanceof Radio)
    return {
      keyDefault: (sample) => (pressKey(sample, false) ? "replay" : "none"),
      applyKey: press,
    };
  if (widget instanceof Input || widget instanceof TextArea) {
    const field = widget;
    return {
      keyDefault: (sample) => textKeyDefault(sample, field instanceof TextArea),
      applyKey: (sample) => {
        if (field.isReadOnly()) return;
        const was = field.getValue();
        const edit = applyTextKey(sample.key, was, field.getSelection());
        if (!edit) return;
        const max = field.getMaxLen();
        if (max !== null && max > 0 && edit.value.length > max && edit.value.length > was.length)
          return;
        field.editValue(edit.value, edit.caret);
      },
    };
  }
  return {};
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
  const Cls = WIDGETS[design.widget];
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
      if (!derivedRows.some((row) => row.key === key)) others[key] = props[key]!;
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
    const read = (row: DesignRow): PropValue => stored(methods[row.reader]!.call(widget));
    /** A widget member that is not a Properties row (a list's selectedIndex):
     *  its fluent setter and `get`/`is` reader, when it has them. */
    const accessor = (key: string) => {
      if (ownKeys.has(key)) return null;
      const stem = key[0]!.toUpperCase() + key.slice(1);
      const set = methods[key];
      const get = methods[`get${stem}`] ?? methods[`is${stem}`];
      return typeof set === "function" && typeof get === "function" ? { set, get } : null;
    };
    // A Label's text as written, when UseMnemonic off shows it escaped or
    // Format formats it, and what the widget then reports as its text.
    let labelRaw: string | null = null;
    let labelShown: string | null = null;
    const call = (row: DesignRow, value: PropValue) => {
      const setter = (widget as unknown as Record<string, (v: unknown) => unknown>)[row.setter];
      setter!.call(widget, live(kindOf.get(row.key) ?? "text", value));
    };
    // A Label keeps its text as written: with Format Markdown it shows it
    // formatted, with UseMnemonic off every & literally, and reading Text
    // back still gives what was stored.
    const labelText = (text: string) => {
      if (!(widget instanceof Text)) return;
      labelRaw = text;
      widget.text(
        values.format === "markdown"
          ? markdown(text)
          : values.useMnemonic === false
            ? literalCaption(text)
            : text,
      );
      labelShown = widget.getText();
    };
    const put = (key: string, value: PropValue) => {
      const row = rows.get(key);
      // The designer always shows a control, and never drags or takes drops:
      // Visible, Draggable and AllowDrop are for run time.
      if (mode === "design" && RUN_ONLY.has(key)) values[key] = value;
      else if (widget instanceof Text && (key === "useMnemonic" || key === "format")) {
        values[key] = value;
        labelText(labelRaw ?? widget.getText());
      } else if (widget instanceof Text && key === "text") labelText(String(value ?? ""));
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
      return !(widget instanceof Text && key === "text") && read(row) === value;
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
    // The widget's own state styles, as the props left them.
    const states = stateStyles(widget, String(props.name ?? "?"));
    const handle = wrapWidget.wrap(widget);
    return {
      widget,
      set:
        mode === "design"
          ? (key, value) => {
              if (unchanged(key, value)) return;
              // A row (Look, Icon) may restyle the face and its states.
              states.reface(() => put(key, value));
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
        // Code may have set a Label's text itself: the widget's is current.
        if (widget instanceof Text && key === "text" && labelRaw !== null) {
          const shown = widget.getText();
          return shown === labelShown ? labelRaw : shown;
        }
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
      ...keyReplay(widget),
      dispose: () => widget.dispose(),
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
