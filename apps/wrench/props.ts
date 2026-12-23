// Properties window model — pure, bun-tested. Turns a selection into the
// PropertyGrid's SECTIONS (one alphabetical list), its VALUES (with the
// keys a multi-selection disagrees on), and turns a grid edit back into one
// form-model operation. The registry's PropSpec list is the single source:
// the Properties window and (in F4) the Wren object model read the same rows.
//
// The sections list must not depend on the document — the grid rebuilds its
// rows whenever it changes, and a rebuild under the caret would swallow the
// commit. `sectionsSignature` is what a caller keys its memo on: it changes
// only when the selected TYPES, the form-vs-control choice, or the view do.

import { ICON_NAMES } from "../../sdk/gui/icon-catalog.ts";
import type {
  PropertySection,
  PropertySpec as GridSpec,
  PropertyValue as GridValue,
  PropertyValues as GridValues,
} from "../../sdk/gui/toolkit.ts";
import { formatPropertyFont, parsePropertyFont } from "../../sdk/gui/property-font.ts";
import { Font } from "../../sdk/std/font.ts";
import { Insets } from "../../sdk/std/insets.ts";
import { COLOR_TEXT_HINT, colorText } from "../../sdk/wren/runtime/controls/appearance.ts";
import { FONT_FAMILIES } from "../../sdk/std/font/families.ts";
import {
  builtinControlType,
  effectiveDefaults,
  type ControlRegistry,
  type PropSpec,
  type PropValue,
} from "../../sdk/wren/runtime/controls/registry.ts";
import {
  blankForm,
  renameControl,
  renameForm,
  resizeControl,
  setFormProp,
  USER_CONTROL_ICONS,
  USER_CONTROL_MIN,
  userControlIcon,
  type FormPropKey,
  removeProp,
  setProp,
  setMobileOverride,
  setStateValue,
  stateLooksOf,
  withMobileOverrides,
  setTabIndex,
  setFormHandler,
  setHandler,
  tabOrder,
  type ControlSpec,
  type WindowDoc,
  type ProjectNames,
  controlById,
  derivedDefault,
  exclusivePeers,
  isFlowed,
  isInGrid,
  renameTrayItem,
  setTrayField,
  setTrayHandler,
} from "../../sdk/wren/runtime/form-model.ts";
import { templateMap } from "../../sdk/wren/runtime/repeater-model.ts";
import {
  trayKind,
  trayKindDefaults,
  trayRowValue,
  trayRowWith,
  type TrayItemSpec,
} from "../../sdk/wren/runtime/tray-model.ts";
import {
  ANCHOR_OPTIONS,
  DEFAULT_ANCHOR,
  SIZING_OPTIONS,
  axisMode,
  modesOf,
  parseAnchor,
  anchorValue,
  parseFrTracks,
} from "../../sdk/wren/runtime/layout.ts";
import {
  STATE_FIELDS,
  STATE_LABELS,
  STATE_NAMES,
  isStateName,
  stateField,
  type StateField,
  type StateName,
} from "../../sdk/wren/runtime/state-looks.ts";
import { findClass, outline } from "../../sdk/wren/runtime/code-model.ts";
import { FORM_EVENTS, USER_CONTROL_EVENTS } from "../../sdk/wren/runtime/prelude.ts";
import {
  formatExposed,
  formatSlots,
  formatRaises,
  parseExposed,
  parseSlots,
  parseRaises,
} from "../../sdk/wren/runtime/surface-model.ts";
import { itemAt } from "../../sdk/std/array.ts";
import { propertyAt } from "../../sdk/std/record.ts";

export const MOBILE_PROPERTY_PREFIX = "mobile:";
export const mobilePropertyKey = (key: string): string => `${MOBILE_PROPERTY_PREFIX}${key}`;
export const basePropertyKey = (key: string): string | null =>
  key.startsWith(MOBILE_PROPERTY_PREFIX) ? key.slice(MOBILE_PROPERTY_PREFIX.length) : null;

/** A state look's rows: `state:<state>:<field>` (Hover Background is
 *  `state:hover:background`). They are not registry rows: each state a
 *  selection has a look for is a section of its own, built from the shared
 *  state vocabulary. */
export const STATE_PROPERTY_PREFIX = "state:";
export const statePropertyKey = (state: StateName, field: string): string =>
  `${STATE_PROPERTY_PREFIX}${state}:${field}`;
export function parseStatePropertyKey(key: string): { state: StateName; field: string } | null {
  if (!key.startsWith(STATE_PROPERTY_PREFIX)) return null;
  const [state, field, ...rest] = key.slice(STATE_PROPERTY_PREFIX.length).split(":");
  if (rest.length || !state || !field || !isStateName(state) || !stateField(field)) return null;
  return { state, field };
}

/** Identity, event wiring and bound values are shared by both layouts. A
 *  state look's field is the control's own, in one state: never per layout. */
export function canOverrideOnMobile(spec: PropSpec): boolean {
  return (
    !spec.key.startsWith(STATE_PROPERTY_PREFIX) &&
    spec.kind !== "readonly" &&
    spec.kind !== "formula" &&
    spec.key !== "name" &&
    spec.key !== "tabIndex" &&
    !["icon", "exposed", "slots", "raises"].includes(spec.key) &&
    eventOfKey(spec.key) === null
  );
}

export function mobileKeysFor(doc: WindowDoc, ids: readonly string[]): ReadonlySet<string> {
  const controls = selectedControls(doc, ids);
  if (controls.length > 1) return new Set();
  const values = controls[0]?.mobile ?? (!controls.length ? doc.form.mobile : undefined) ?? {};
  const keys = new Set(Object.keys(values));
  if (keys.has("widthSizing")) keys.add("width");
  if (keys.has("heightSizing")) keys.add("height");
  return keys;
}

function hasMobileRowKey(keys: ReadonlySet<string>, key: string): boolean {
  return (
    keys.has(key) ||
    (key === "widthSizing" && keys.has("width")) ||
    (key === "heightSizing" && keys.has("height"))
  );
}

/** The window's own rows: what the designer stores about a window (WindowSpec) —
 *  its toolkit Window's title, content size and background, the frame switches
 *  it is made with, where it opens, whether it takes drops, initial focus. */
export const FORM_PROPS: readonly PropSpec[] = [
  {
    key: "name",
    label: "(Name)",
    kind: "text",
    description:
      "The window's class name in code (`class Window1 is Window`). Renaming it renames the class.",
  },
  {
    key: "text",
    label: "Title",
    kind: "text",
    description: "The text in the window's title bar at run time (`this.title` in code).",
  },
  {
    key: "width",
    label: "Width",
    kind: "number",
    min: 100,
    description: "Width of the window's client area, in pixels (`this.width`).",
  },
  {
    key: "height",
    label: "Height",
    kind: "number",
    min: 60,
    description: "Height of the window's client area, in pixels (`this.height`).",
  },
  {
    key: "minWidth",
    label: "Minimum Width",
    kind: "number",
    min: 0,
    description:
      "The narrowest the user can make the window's client area, in pixels. 0 leaves it to the desktop.",
  },
  {
    key: "minHeight",
    label: "Minimum Height",
    kind: "number",
    min: 0,
    description:
      "The shortest the user can make the window's client area, in pixels. 0 leaves it to the desktop.",
  },
  {
    key: "resizable",
    label: "Resizable",
    kind: "boolean",
    description:
      "Whether the user can resize the window by its edges (and maximize it). Off while Titlebar is off.",
  },
  {
    key: "titlebar",
    label: "Titlebar",
    kind: "boolean",
    description:
      "Whether the window has a titlebar. Without one it has no title, buttons or resize edges, and the other window switches do nothing.",
  },
  {
    key: "closable",
    label: "Closable",
    kind: "boolean",
    description:
      "Whether the titlebar has a Close button. Code can still close the window (close()).",
  },
  {
    key: "minimizable",
    label: "Minimizable",
    kind: "boolean",
    description: "Whether the titlebar has a Minimize button.",
  },
  {
    key: "maximizable",
    label: "Maximizable",
    kind: "boolean",
    description:
      "Whether the titlebar has a Maximize button. Only a resizable window can be maximized.",
  },
  {
    key: "utility",
    label: "Utility Window",
    kind: "boolean",
    description: "Use a compact tool-window titlebar for this window.",
  },
  {
    key: "backColor",
    label: "Background",
    kind: "color",
    theme: true,
    description:
      "Background colour of the window (`this.background`). Theme follows the desktop's light/dark palette.",
  },
  {
    key: "startPosition",
    label: "StartUpPosition",
    kind: "enum",
    options: [
      { value: "center", label: "Center" },
      { value: "remember", label: "Remember position" },
    ],
    description:
      "Where the window opens: Center centres it on the screen every time; Remember position centres it the first time, then opens it where the user last left it.",
  },
  {
    key: "allowDrop",
    label: "AllowDrop",
    kind: "boolean",
    description:
      "Whether things can be dropped on the running window: dragged controls and files from Filer raise the window's DragOver and Drop. A control that allows drops (its Allow Drop and Drop Filter) takes what lands on it.",
  },
  {
    key: "initialFocus",
    label: "Initial Focus",
    kind: "enum",
    options: [{ value: "", label: "(automatic)" }],
    description:
      "The control that receives focus when the window opens (`initialFocus`). (automatic) focuses the first text field or default button when shown as a dialog.",
  },
];

/** A UserControl surface's own rows (F15): it is no window, so it has only
 *  its name and its size. */
const USER_CONTROL_PROPS: readonly PropSpec[] = [
  {
    key: "name",
    label: "(Name)",
    kind: "text",
    description:
      "The UserControl's class name in code (`class Rating is UserControl`), and the control type a form places. Renaming it renames the class.",
  },
  {
    key: "width",
    label: "Width",
    kind: "number",
    min: USER_CONTROL_MIN.width,
    description: "Width a placed one starts at, in pixels.",
  },
  {
    key: "height",
    label: "Height",
    kind: "number",
    min: USER_CONTROL_MIN.height,
    description: "Height a placed one starts at, in pixels.",
  },
  {
    key: "icon",
    label: "Icon",
    kind: "enum",
    options: USER_CONTROL_ICONS.map((icon) => ({ value: icon, label: icon, trailingIcon: icon })),
    description:
      "Its glyph in the Toolbox and the Project Explorer. Give each UserControl its own, so the Toolbox tells them apart.",
  },
  {
    key: "exposed",
    label: "Exposed",
    kind: "list",
    description:
      "What a form that places it can set, each forwarding to one of its controls' properties: one per line, name = control.property (color = score.foreground). Its controls themselves stay its own. A property its code declares with an annotated setter (value=(n as Num)) is exposed without a line here.",
  },
  {
    key: "slots",
    label: "Slots",
    kind: "list",
    description:
      "Where a form that places it can put its own controls, one per line: name = container (body = frame1). The controls placed there are the form's — its names, its handlers — drawn inside this UserControl's container.",
  },
  {
    key: "raises",
    label: "Raises",
    kind: "list",
    description:
      'The events it raises for the form to handle, one per line: Changed(value: num). raise("Changed", {"value": 3}) in its code raises one; the form wires it in the placed one\'s Events rows.',
  },
];

/** The window switches that do nothing without a titlebar. */
const TITLED_SWITCHES = new Set(["resizable", "closable", "minimizable", "maximizable"]);

/** Focusable control names on `doc` (excluding repeater template controls and pure layout containers). */
function initialFocusChoices(doc: WindowDoc): string[] {
  const under = templateMap(doc.controls);
  return tabOrder(doc)
    .filter((c) => {
      if (under.has(c.id)) return false;
      const builtin = builtinControlType(c.type);
      return !builtin || builtin.design.container === null;
    })
    .map((c) => c.name);
}

/** The window's rows as its switches leave them: without a titlebar the other
 *  window switches are read-only (they do nothing), and Maximizable is while
 *  the window cannot be resized. */
function formSpecs(doc: WindowDoc): readonly PropSpec[] {
  const { titlebar, resizable } = doc.form;
  const focusOptions = [
    { value: "", label: "(automatic)" },
    ...initialFocusChoices(doc).map((name) => ({ value: name, label: name })),
  ];
  return FORM_PROPS.map((spec) => {
    if (spec.key === "initialFocus" && spec.kind === "enum") {
      return { ...spec, options: focusOptions };
    }
    return !titlebar && TITLED_SWITCHES.has(spec.key)
      ? readOnly(spec, "Turn Titlebar on to change it.")
      : !resizable && spec.key === "maximizable"
        ? readOnly(spec, "Turn Resizable on to change it.")
        : spec;
  });
}

function selectedControls(doc: WindowDoc, ids: readonly string[]): ControlSpec[] {
  return doc.controls.filter((c) => ids.includes(c.id));
}

/** The states every selected control has a look for, in file order: the
 *  sections Properties shows. Nothing selected (the form) has none. */
export function sharedStates(doc: WindowDoc, ids: readonly string[]): StateName[] {
  const controls = selectedControls(doc, ids);
  if (!controls.length) return [];
  return STATE_NAMES.filter((state) => controls.every((c) => state in stateLooksOf(c)));
}

// ── Placement rows (F8) ─────────────────────────────────────────────────
// A control in a Row or Box is laid out by it: Left/Top are read-only.
// Width and Height are each a number with its sizing mode beside it (the
// grid's size row: Fixed / Hug / Fill). Every other control gets Anchor —
// the one edge per axis a Fixed or Hug control follows; Fill follows both.

const ANCHOR_SPEC: PropSpec = {
  key: "anchor",
  label: "Anchor",
  kind: "enum",
  description:
    "The edge of its container (the form, a Frame, a Box) this control keeps its distance to on each axis when the container is resized. To stretch with the container, set Width or Height to Fill instead.",
  options: ANCHOR_OPTIONS,
};

/** The sizing modes' own rows are shown inside the Width and Height rows. */
const SIZING_KEYS = new Set(["widthSizing", "heightSizing"]);

/** Icons for the alignment pickers (the grid's segmented rows). */
const ALIGN_ICONS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  textAlign: {
    left: "text-align-left",
    center: "text-align-center",
    right: "text-align-right",
    justify: "text-align-justify",
  },
  verticalAlignment: {
    top: "text-align-top",
    middle: "text-align-middle",
    bottom: "text-align-bottom",
  },
};

function readOnly(spec: PropSpec, why: string): PropSpec {
  return {
    key: spec.key,
    label: spec.label,
    kind: "readonly",
    description: `${spec.description} ${why}`,
  };
}

/** The rows for a selection: the form's when nothing is selected, one type's
 *  rows for a single control, and the intersection (by key) for several —
 *  minus `(Name)`, which cannot mean anything for two controls at once. */
export function specsFor(
  types: ControlRegistry,
  doc: WindowDoc,
  ids: readonly string[],
): readonly PropSpec[] {
  const controls = selectedControls(doc, ids);
  if (!controls.length)
    return doc.form.userControl
      ? [...USER_CONTROL_PROPS, ...eventRows(doc, USER_CONTROL_EVENTS)]
      : [...formSpecs(doc), ...eventRows(doc, FORM_EVENTS)];
  const kinds = [...new Set(controls.map((c) => c.type))];
  const firstKind = kinds[0];
  if (firstKind === undefined) throw new Error("Selected controls have no types");
  let specs = types.type(firstKind).props;
  for (const type of kinds.slice(1)) {
    const keys = new Set(types.type(type).props.map((p) => p.key));
    specs = specs.filter((p) => keys.has(p.key));
  }
  specs = [...placementSpecs(doc, controls, specs), ...eventSpecs(types, doc, controls)];
  return controls.length > 1 ? specs.filter((p) => p.key !== "name") : specs;
}

function placementSpecs(
  doc: WindowDoc,
  controls: readonly ControlSpec[],
  specs: readonly PropSpec[],
): readonly PropSpec[] {
  const flowed = controls.filter((c) => isFlowed(doc, c.id));
  // Column Span is the grid's: only a control every one of whose parents is a grid has it.
  if (!controls.every((c) => isInGrid(doc, c.id)))
    specs = specs.filter((spec) => spec.key !== "colSpan");
  if (flowed.length === controls.length) {
    const byRow = "The Row or Box it is in places it.";
    return specs.map((spec) =>
      spec.key === "left" || spec.key === "top" ? readOnly(spec, byRow) : spec,
    );
  }
  return flowed.length ? specs : [...specs, ANCHOR_SPEC];
}

// ── Events rows (F11, T3) ─────────────────────────────────────────────────
// One row per event the selection shares (the form's own, with nothing
// selected): which method it runs. This is the only wiring there is — a
// method's name means nothing, and an event with no method runs nothing. The
// method gets the event (e.source is the control), so any controls — of any
// types — can share it. Picking for a multi-selection wires every selected
// control's event to the method.

/** An Events row's key: "on:Click". */
export const EVENT_KEY = "on:";
/** The Events rows' "New handler…" choice (the view asks for a name). */
export const NEW_HANDLER = "*new";

/** The event an Events row stands for, or null for any other row. */
export function eventOfKey(key: string): string | null {
  return key.startsWith(EVENT_KEY) ? key.slice(EVENT_KEY.length) : null;
}

/** Methods an event can be wired to: the form class's instance methods,
 *  plus any name something is already wired to (kept visible when its
 *  method was deleted or is not written yet). Sorted. */
export function handlerChoices(doc: WindowDoc): string[] {
  const names = new Set<string>();
  for (const m of findClass(outline(doc.code), doc.form.name)?.members ?? [])
    if (m.kind === "method") names.add(m.name);
  for (const method of Object.values(doc.form.handlers ?? {})) names.add(method);
  for (const c of doc.controls)
    for (const method of Object.values(c.handlers ?? {})) names.add(method);
  for (const m of doc.commands) if (m.handler) names.add(m.handler);
  for (const t of doc.tray ?? [])
    for (const method of Object.values(t.handlers ?? {})) names.add(method);
  return [...names].sort((a, b) => a.localeCompare(b));
}

function eventSpecs(
  types: ControlRegistry,
  doc: WindowDoc,
  controls: readonly ControlSpec[],
): PropSpec[] {
  const first = itemAt(controls, 0);
  if (!first) return [];
  const rest = controls.slice(1);
  const shared = types
    .type(first.type)
    .events.filter((e) =>
      rest.every((c) => types.type(c.type).events.some((o) => o.name === e.name)),
    );
  return eventRows(doc, shared);
}

/** One Events row per event: which method it runs. */
function eventRows(doc: WindowDoc, events: readonly { readonly name: string }[]): PropSpec[] {
  const choices = handlerChoices(doc);
  return events.map((e) => ({
    key: EVENT_KEY + e.name,
    label: e.name,
    kind: "enum" as const,
    description: `The method ${e.name} runs, or (none): nothing runs. The method gets the event as its one parameter — e.source is what it happened to, and a key or mouse event has e.key, e.x, e.shift … — so several controls can share one. It runs for the user only, never when code sets a property.`,
    options: [
      { value: "", label: "(none)" },
      ...choices.map((name) => ({ value: name, label: name })),
      { value: NEW_HANDLER, label: "New handler…" },
    ],
  }));
}

// ── The component tray's rows (F16 § 4) ─────────────────────────────────
// A selected chip shows (Name), its kind's rows (a Signal's Type and Value, a
// Computed's Formula and Type, a generated kind's settable properties) and an
// Events row per event its kind has (a Timer's Tick) — wired like a control's.

const TRAY_NAME_SPEC: PropSpec = {
  key: "name",
  label: "(Name)",
  kind: "text",
  description:
    "What the form's code calls it (count, tick). It shares the controls' names: a control and a component cannot both be called the same.",
};

/** The rows for one tray item. An unknown kind (a file from a newer
 *  catalog) shows (Name) alone. */
export function traySpecsFor(
  doc: WindowDoc,
  item: TrayItemSpec,
  recordNames?: readonly string[],
): readonly PropSpec[] {
  const kind = trayKind(item.kind);
  // A record row (a Store's Of) picks one of the project's Records.
  const rows = (kind?.rows ?? []).map((row): PropSpec => {
    const { role, ...spec } = row;
    if (role !== "record" || !recordNames) return spec;
    const current = String(trayRowValue(item, row.key) ?? "");
    return {
      ...spec,
      kind: "enum",
      options: [
        { value: "", label: "(Choose Record)" },
        ...recordNames.map((name) => ({ value: name, label: name })),
        ...(current && !recordNames.includes(current)
          ? [{ value: current, label: `${current} (missing)` }]
          : []),
      ],
    };
  });
  return [TRAY_NAME_SPEC, ...rows, ...eventRows(doc, kind?.events ?? [])];
}

/** Changes exactly when `traySpecsFor` would produce a different list. */
export function traySignature(
  doc: WindowDoc,
  item: TrayItemSpec,
  recordNames?: readonly string[],
): string {
  const record = trayRowWith(trayKind(item.kind), "record");
  return `tray|${item.kind}|${handlerChoices(doc).join(",")}|${recordNames?.join(",") ?? ""}|${record ? String(trayRowValue(item, record.key) ?? "") : ""}`;
}

/** What one tray row reads: the item's own text (name, type, value,
 *  formula), a wired handler, or one of its kind's props. */
export function readTrayProp(item: TrayItemSpec, key: string): PropValue {
  const event = eventOfKey(key);
  if (event !== null) return item.handlers?.[event] ?? "";
  return key === "name" ? item.name : trayRowValue(item, key);
}

export function trayValuesFor(doc: WindowDoc, item: TrayItemSpec): GridValues {
  const values: Record<string, GridValue> = {};
  for (const spec of traySpecsFor(doc, item))
    values[spec.key] = toGridValue(readTrayProp(item, spec.key));
  return values;
}

/** The row roles whose text a fresh item starts without. */
const EMPTY_ROLES: ReadonlySet<string> = new Set(["type", "expression", "formula"]);

/** A fresh item of the kind: its rows' defaults (the grid bolds what differs);
 *  (Name) and the intrinsic texts are always set. */
export function trayDefaultsFor(doc: WindowDoc, item: TrayItemSpec): GridValues {
  const out: Record<string, GridValue> = {};
  const defaults = trayKindDefaults(item.kind);
  const roles = new Map(trayKind(item.kind)?.rows.map((r) => [r.key, r.role]) ?? []);
  for (const spec of traySpecsFor(doc, item)) {
    if (spec.key === "name") continue;
    if (eventOfKey(spec.key) !== null) out[spec.key] = "";
    // A type, expression or formula row (a Signal's Type and Value, a
    // Computed's Formula) starts empty.
    else if (EMPTY_ROLES.has(roles.get(spec.key) ?? "")) out[spec.key] = "";
    else if (spec.key in defaults) {
      const value = defaults[spec.key];
      if (value !== undefined) out[spec.key] = toGridValue(value);
    }
  }
  return out;
}

/** One grid edit on a tray item → one document (`PropertyEditError` with the
 *  message the user should see). */
export function applyTrayEdit(
  doc: WindowDoc,
  item: TrayItemSpec,
  key: string,
  value: GridValue,
  phase: "preview" | "commit" = "commit",
  recordNames?: readonly string[],
): WindowDoc {
  const spec = traySpecsFor(doc, item, recordNames).find((p) => p.key === key);
  if (!spec) return doc;
  let next = coerce(spec, value, phase !== "preview");
  const event = eventOfKey(key);
  if (event !== null) {
    if (next === NEW_HANDLER) throw new PropertyEditError("Name the new handler first.");
    try {
      return setTrayHandler(doc, item.id, event, next === "" ? null : String(next));
    } catch (err) {
      throw new PropertyEditError((err as Error).message);
    }
  }
  if (key === "name") {
    // A preview never renames (a half-typed name is not a refusal).
    if (phase === "preview") return doc;
    try {
      return renameTrayItem(doc, item.id, String(next));
    } catch (err) {
      throw new PropertyEditError((err as Error).message);
    }
  }
  return setTrayField(doc, item.id, key, next);
}

/** Changes exactly when `sectionsFor` would produce a different list. */
export function sectionsSignature(doc: WindowDoc, ids: readonly string[]): string {
  const controls = selectedControls(doc, ids);
  const mobile = [...mobileKeysFor(doc, ids)].sort().join(",");
  // The form's window switches decide which of its rows are read-only.
  if (!controls.length)
    return `window|${String(doc.form.titlebar)}|${String(doc.form.resizable)}|${handlerChoices(doc).join(",")}|${initialFocusChoices(doc).join(",")}${mobile ? `|${mobile}` : ""}`;
  // The Events rows offer the form's methods.
  const choices = handlerChoices(doc).join(",");
  const types = [...new Set(controls.map((c) => c.type))].sort();
  // Where each sits decides the placement rows (and which are read-only).
  const placement = controls
    .map((c) => (isInGrid(doc, c.id) ? "g" : isFlowed(doc, c.id) ? "f" : "p"))
    .sort()
    .join("");
  const states = sharedStates(doc, ids).join(",");
  return `${types.join("+")}|${controls.length > 1 ? "multi" : "one"}|${placement}|${choices}${mobile ? `|${mobile}` : ""}${states ? `|states:${states}` : ""}`;
}

function gridSpec(spec: PropSpec, keys: ReadonlySet<string>): GridSpec {
  const base = {
    key: spec.key,
    label: spec.label,
    description: spec.description,
  };
  if (spec.kind === "text" && spec.format === "icon")
    return { ...base, kind: "icon", icons: ICON_NAMES };
  if (spec.key === "icon" && spec.kind === "enum")
    return { ...base, kind: "icon", icons: spec.options.map((option) => option.value) };
  // Width / Height: the number and its sizing mode, one row (Figma's W/H).
  if ((spec.key === "width" || spec.key === "height") && spec.kind === "number") {
    const modeKey = spec.key === "width" ? "widthSizing" : "heightSizing";
    if (keys.has(modeKey))
      return {
        ...base,
        kind: "size",
        modeKey,
        modes: SIZING_OPTIONS,
        fixedMode: "fixed",
        min: spec.min,
        max: spec.max,
        description: `${spec.description} Beside it: Fixed keeps this number; Hug sizes the control to its content (a Row, Column or Frame to the controls in it); Fill takes its container's space.`,
      };
  }
  const icons = propertyAt(ALIGN_ICONS, spec.key);
  if (icons && spec.kind === "enum" && spec.options.every((o) => icons[o.value])) {
    // In the picker's reading order (left, centre, right), not the stored one.
    const order = Object.keys(icons);
    return {
      ...base,
      kind: "segmented",
      options: [...spec.options]
        .sort((a, b) => order.indexOf(a.value) - order.indexOf(b.value))
        .map((o) => ({ ...o, icon: icons[o.value] })),
    };
  }
  switch (spec.kind) {
    case "number":
      return { ...base, kind: "number", min: spec.min, max: spec.max, step: spec.step };
    case "enum":
      return { ...base, kind: "enum", options: spec.options };
    case "color":
      return spec.theme ? { ...base, kind: "color", unset: "Theme" } : { ...base, kind: "color" };
    case "font":
      return { ...base, kind: "font", families: FONT_FAMILIES, minSize: 6, maxSize: 96 };
    case "formula":
      return { ...base, kind: "formula", linkable: spec.linkable === true };
    default:
      return { ...base, kind: spec.kind };
  }
}

function byLabel(a: PropSpec, b: PropSpec): number {
  // VB6 pins (Name) first.
  if (a.key === "name") return -1;
  if (b.key === "name") return 1;
  return a.label.localeCompare(b.label);
}

const STATE_PHRASES: Readonly<Record<StateName, string>> = {
  hover: "the pointer is over the control",
  pressed: "the control is being pressed",
  selected: "the control is selected (checked, or the current item)",
  focus: "the control has keyboard focus",
};

/** A state field as a Properties row spec (registry shape), for `coerce` and
 *  the undo step's name. */
export function stateFieldSpec(state: StateName, field: StateField): PropSpec {
  const base = {
    key: statePropertyKey(state, field.key),
    label: field.label,
    description: `${field.label} while ${STATE_PHRASES[state]}. A field left at its starting value keeps the control's own look; remove the look from the right-click menu.`,
  };
  switch (field.kind) {
    case "color":
      return { ...base, kind: "color", theme: true };
    case "number":
      return { ...base, kind: "number", min: field.min, max: field.max, step: field.step };
    case "enum":
      return {
        ...base,
        kind: "enum",
        options: (field.options ?? []).map((value) => ({ value, label: value })),
      };
    case "boolean":
      return { ...base, kind: "boolean" };
  }
}

function stateGridSpec(state: StateName, field: StateField): GridSpec {
  const spec = stateFieldSpec(state, field);
  // A colour not yet chosen is the control's own ("Normal"): clearing returns to it.
  return spec.kind === "color"
    ? {
        key: spec.key,
        label: spec.label,
        description: spec.description,
        kind: "color",
        unset: "Normal",
      }
    : gridSpec(spec, new Set());
}

/** One flush alphabetical list (VB6's default view), `(Name)` pinned first. */
export function sectionsFor(
  specs: readonly PropSpec[],
  mobileKeys: ReadonlySet<string> = new Set(),
  states: readonly StateName[] = [],
  /** The rows a formula can drive show the grid's Bind to… button (a
   *  single form or control; never a tray item, whose rows are not bound). */
  bindable = false,
): PropertySection[] {
  const keys = new Set(specs.map((s) => s.key));
  const grid = (spec: PropSpec): GridSpec => {
    const row = gridSpec(spec, keys);
    return bindable &&
      spec.kind !== "readonly" &&
      spec.key !== "name" &&
      eventOfKey(spec.key) === null
      ? { ...row, bindable: true }
      : row;
  };
  const props = specs.filter(
    (s) =>
      eventOfKey(s.key) === null &&
      // Shown inside Width / Height.
      !(SIZING_KEYS.has(s.key) && keys.has(s.key === "widthSizing" ? "width" : "height")),
  );
  const events = specs.filter((s) => eventOfKey(s.key) !== null);
  return [
    {
      id: "all",
      specs: [...props].sort(byLabel).flatMap((spec) => {
        const base = grid(spec);
        if (!mobileKeys.has(spec.key) || !canOverrideOnMobile(spec)) return [base];
        const child: GridSpec =
          base.kind === "size"
            ? {
                ...base,
                key: mobilePropertyKey(spec.key),
                modeKey: mobilePropertyKey(base.modeKey),
                label: "Mobile",
                ariaLabel: `Mobile ${spec.label}`,
                indent: true,
                bindable: false,
              }
            : {
                ...base,
                key: mobilePropertyKey(spec.key),
                label: "Mobile",
                ariaLabel: `Mobile ${spec.label}`,
                indent: true,
                bindable: false,
              };
        return [base, child];
      }),
    },
    // One section per state look, in file order. No widgets in them: the
    // store caches sections by signature, and a grid rebuild disposes a
    // section's tools. A look is removed from the row or canvas menu.
    ...STATE_NAMES.filter((state) => states.includes(state)).map(
      (state): PropertySection => ({
        id: `state:${state}`,
        label: STATE_LABELS[state],
        specs: STATE_FIELDS.map((field) => stateGridSpec(state, field)),
      }),
    ),
    // Below the properties, in the registry's order (the default event first).
    ...(events.length ? [{ id: "events", label: "Events", specs: events.map(grid) }] : []),
  ];
}

/** What a state field reads before a look sets it: the control's own value
 *  for a fill or ink (its Normal look), else the field's neutral value. */
function stateStart(types: ControlRegistry, control: ControlSpec, field: StateField): PropValue {
  switch (field.key) {
    case "background":
    case "foreground":
      return (
        control.props[field.key] ??
        (types.has(control.type)
          ? effectiveDefaults(types.type(control.type), control.props, control.name)[field.key]
          : undefined) ??
        null
      );
    case "opacity":
      return 1;
    case "weight":
      return Font.parse(String(control.props.font ?? ""))?.bold ? "bold" : "normal";
    case "underline":
      return false;
    case "cursor":
      return "default";
    default:
      return "";
  }
}

function stateFieldValue(
  types: ControlRegistry,
  control: ControlSpec,
  state: StateName,
  field: StateField,
): PropValue {
  return stateLooksOf(control)[state]?.[field.key] ?? stateStart(types, control, field);
}

/** A stored value as the grid shows it: null (theme) colours are "". */
export function toGridValue(value: PropValue): GridValue {
  return value === null ? "" : value;
}

export function readProp(doc: WindowDoc, control: ControlSpec | null, key: string): PropValue {
  const event = eventOfKey(key);
  if (!control && event !== null) return doc.form.handlers?.[event] ?? "";
  if (!control && doc.form.userControl && key === "exposed") return formatExposed(doc);
  if (!control && doc.form.userControl && key === "raises") return formatRaises(doc);
  if (!control && doc.form.userControl && key === "slots") return formatSlots(doc);
  if (!control && doc.form.userControl && key === "icon") return userControlIcon(doc.form);
  if (!control) {
    // Every other form row is the FormSpec field of the same name.
    const form = doc.form as unknown as Readonly<Record<string, PropValue | undefined>>;
    return FORM_PROPS.some((p) => p.key === key) ? (form[key] ?? null) : null;
  }
  if (event !== null) return control.handlers?.[event] ?? "";
  switch (key) {
    case "font": {
      // Stored as the Font's text (`serif 18px bold`); the grid edits a record.
      const font = Font.parse(String(control.props.font ?? "")) ?? Font.default();
      return formatPropertyFont({
        family: font.name,
        size: font.size,
        bold: font.bold,
        italic: font.italic,
        underline: font.underline,
      });
    }
    case "name":
      return control.name;
    case "left":
      return control.x;
    case "top":
      return control.y;
    case "width":
      return control.width;
    case "height":
      return control.height;
    case "tabIndex":
      return control.tabIndex;
    case "widthSizing":
      return axisMode(control.props, "width");
    case "heightSizing":
      return axisMode(control.props, "height");
    case "anchor":
      return typeof control.props.anchor === "string"
        ? anchorValue(parseAnchor(control.props.anchor))
        : DEFAULT_ANCHOR;
    case "group":
      return typeof control.props.group === "string" ? control.props.group : "";
    default:
      // A derived row nobody set reads what the control's other rows give it.
      return control.props[key] ?? derivedDefault(control, key) ?? null;
  }
}

/** The grid shows fonts as an editor record; the project stores a Font value. */
export function storedMobileValue(
  doc: WindowDoc,
  control: ControlSpec | null,
  key: string,
): PropValue {
  return key === "font" && control ? (control.props.font ?? null) : readProp(doc, control, key);
}

/** Where the designer laid a control out, when its layout decides its size
 *  (Hug, Fill): the Width/Height rows show that, not the stored number. */
export type LaidOut = (id: string) => { readonly width: number; readonly height: number } | null;

/** The control with its Hug/Fill axes at their laid-out size. */
function asLaidOut(control: ControlSpec, laidOut: LaidOut | undefined): ControlSpec {
  const modes = modesOf(control.props);
  if (!laidOut || (modes.width === "fixed" && modes.height === "fixed")) return control;
  const size = laidOut(control.id);
  if (!size) return control;
  return {
    ...control,
    ...(modes.width !== "fixed" ? { width: Math.round(size.width) } : {}),
    ...(modes.height !== "fixed" ? { height: Math.round(size.height) } : {}),
  };
}

/** Values for every spec in the selection, plus the keys where the selected
 *  controls disagree (rendered blank; an edit still applies to all). */
export function valuesFor(
  types: ControlRegistry,
  doc: WindowDoc,
  ids: readonly string[],
  laidOut?: LaidOut,
): { values: GridValues; mixed: readonly string[] } {
  const controls = selectedControls(doc, ids).map((c) => asLaidOut(c, laidOut));
  const specs = specsFor(types, doc, ids);
  const values: Record<string, GridValue> = {};
  const mixed: string[] = [];
  const targets: (ControlSpec | null)[] = controls.length ? controls : [null];
  // A control whose type is not the Toolbox's (a UserControl, F15) keeps
  // only the values set on it: a row it has none for reads its default.
  const read = (target: ControlSpec | null, key: string, source = doc): PropValue => {
    const value = readProp(source, target, key);
    if (value !== null || !target || builtinControlType(target.type) || !types.has(target.type))
      return value;
    return types.type(target.type).defaultProps(target.name)[key] ?? null;
  };
  for (const spec of specs) {
    const first = read(targets[0] ?? null, spec.key);
    // A read-only switch reads like the editable one does (True/False).
    values[spec.key] =
      spec.kind === "readonly" && typeof first === "boolean"
        ? first
          ? "True"
          : "False"
        : toGridValue(first);
    if (targets.slice(1).some((t) => read(t, spec.key) !== first)) mixed.push(spec.key);
  }
  const mobileKeys = mobileKeysFor(doc, ids);
  if (mobileKeys.size) {
    const mobileDoc = withMobileOverrides(doc);
    const target = controls[0] ? (controlById(mobileDoc, controls[0].id) ?? null) : null;
    for (const spec of specs) {
      if (!canOverrideOnMobile(spec)) continue;
      if (!hasMobileRowKey(mobileKeys, spec.key)) continue;
      values[mobilePropertyKey(spec.key)] = toGridValue(read(target, spec.key, mobileDoc));
    }
  }
  for (const state of sharedStates(doc, ids))
    for (const field of STATE_FIELDS) {
      const key = statePropertyKey(state, field.key);
      const [first, ...rest] = controls.map((c) => stateFieldValue(types, c, state, field));
      values[key] = toGridValue(first ?? null);
      if (rest.some((value) => value !== first)) mixed.push(key);
    }
  return { values, mixed };
}

/** Keys VB6 always shows as set (bold): the identifier and the placement a
 *  designer always writes. They get no default. */
const ALWAYS_SET = new Set(["name", "left", "top", "tabIndex"]);

/** What each row reads on a freshly created object of the selection's (first)
 *  type — the grid bolds every value that differs. A control's defaults can
 *  depend on its name (a Label's Text starts as its name), so they are
 *  computed per object, never baked into the sections. */
export function defaultsFor(
  types: ControlRegistry,
  doc: WindowDoc,
  ids: readonly string[],
): GridValues {
  const specs = specsFor(types, doc, ids);
  const control = itemAt(selectedControls(doc, ids), 0);
  const mobileKeys = mobileKeysFor(doc, ids);
  const out: Record<string, GridValue> = {};
  if (!control) {
    // A blank form's settings, keeping this form's name (its Text starts
    // as the name) and lock state.
    const form = doc.form;
    const fresh: WindowDoc = {
      ...doc,
      form: { ...blankForm().form, name: form.name, text: form.name, locked: form.locked },
    };
    for (const spec of specs)
      if (!ALWAYS_SET.has(spec.key)) out[spec.key] = toGridValue(readProp(fresh, null, spec.key));
    for (const spec of specs)
      if (hasMobileRowKey(mobileKeys, spec.key))
        out[mobilePropertyKey(spec.key)] = toGridValue(readProp(doc, null, spec.key));
    return out;
  }
  const kind = types.type(control.type);
  // A fresh control has every event on its default handler.
  const { handlers: _handlers, ...plain } = control;
  const fresh: ControlSpec = {
    ...plain,
    width: kind.defaultSize.width,
    height: kind.defaultSize.height,
    // Each derived row's default follows this control's other rows.
    props: effectiveDefaults(kind, control.props, control.name),
  };
  for (const spec of specs)
    if (!ALWAYS_SET.has(spec.key)) out[spec.key] = toGridValue(readProp(doc, fresh, spec.key));
  for (const spec of specs)
    if (hasMobileRowKey(mobileKeys, spec.key))
      out[mobilePropertyKey(spec.key)] = toGridValue(readProp(doc, control, spec.key));
  // A state field starts at the control's Normal look (or its neutral value).
  for (const state of sharedStates(doc, ids))
    for (const field of STATE_FIELDS)
      out[statePropertyKey(state, field.key)] = toGridValue(stateStart(types, control, field));
  return out;
}

/** What to put back into a LIVE widget for the derived rows that were stored
 *  (`previous` holds the keys) and are not any more: an unset text row is
 *  empty (the widget's own value shows through), another reads what the
 *  control's other rows give it. */
export function unsetDerivedValues(
  types: ControlRegistry,
  control: ControlSpec,
  previous: ReadonlySet<string>,
): Record<string, PropValue> {
  const out: Record<string, PropValue> = {};
  if (!types.has(control.type)) return out;
  const kind = types.type(control.type);
  const defaults = effectiveDefaults(kind, control.props, control.name);
  for (const row of kind.design.rows) {
    if (!row.derived || !previous.has(row.key) || row.key in control.props) continue;
    out[row.key] =
      row.kind === "text" || row.kind === "multiline" ? "" : (defaults[row.key] ?? null);
  }
  return out;
}

export class PropertyEditError extends Error {
  override readonly name = "PropertyEditError";
}

/** `n` to the nearest multiple of `step`, without the float noise (1.05, not 1.0500000000000003). */
function roundToStep(n: number, step: number): number {
  const places = (String(step).split(".")[1] ?? "").length;
  return Number((Math.round(n / step) * step).toFixed(places));
}

function coerce(spec: PropSpec, value: GridValue, clamp: boolean): PropValue {
  switch (spec.kind) {
    case "number": {
      const n = Number(value);
      if (!Number.isFinite(n)) throw new PropertyEditError(`${spec.label} must be a number.`);
      // A row with a step takes fractions to that step (Line Height, 0.05);
      // any other is whole.
      let out = spec.step === undefined ? Math.round(n) : roundToStep(n, spec.step);
      // A commit lands inside the range. A preview of a not-yet-finished
      // number (the "1" in "12") must not be rewritten to the floor, or the
      // grid echoes that floor back into the focused field.
      if (!clamp) {
        if (spec.min !== undefined && out < spec.min)
          throw new PropertyEditError(`${spec.label} is below ${String(spec.min)}.`);
        if (spec.max !== undefined && out > spec.max)
          throw new PropertyEditError(`${spec.label} is above ${String(spec.max)}.`);
        return out;
      }
      if (spec.min !== undefined) out = Math.max(spec.min, out);
      if (spec.max !== undefined) out = Math.min(spec.max, out);
      return out;
    }
    case "boolean":
      return value === true || value === "true";
    case "color": {
      if (String(value).trim() === "" && spec.theme) return null;
      const text = colorText(value);
      if (text === null) throw new PropertyEditError(`${spec.label} must be ${COLOR_TEXT_HINT}.`);
      return text;
    }
    case "enum": {
      const text = String(value);
      if (!spec.options.some((o) => o.value === text))
        throw new PropertyEditError(`${spec.label} has no option "${text}".`);
      return text;
    }
    case "readonly":
      throw new PropertyEditError(`${spec.label} is read-only.`);
    case "path":
      return String(value).trim();
    default:
      return String(value);
  }
}

/** A state look's row edited: the field on every selected control that has
 *  the look. An empty value takes the field away (the control's own look
 *  shows through again). */
function applyStateEdit(
  doc: WindowDoc,
  ids: readonly string[],
  { state, field }: { state: StateName; field: string },
  value: GridValue,
  phase: "preview" | "commit",
): WindowDoc {
  if (!sharedStates(doc, ids).includes(state)) return doc;
  let next: PropValue | undefined;
  if (value === "") next = undefined;
  else {
    const descriptor = stateField(field);
    if (!descriptor) throw new PropertyEditError(`Unknown state field: ${field}`);
    next = coerce(stateFieldSpec(state, descriptor), value, phase !== "preview");
  }
  let out = doc;
  try {
    for (const control of selectedControls(doc, ids))
      out = setStateValue(out, control.id, state, field, next);
  } catch (err) {
    throw new PropertyEditError((err as Error).message);
  }
  return out;
}

/** One grid edit → one document. Throws `PropertyEditError` with the message
 *  the user should see (a bad name, a bad colour, a read-only row). */
export function applyPropertyEdit(
  types: ControlRegistry,
  doc: WindowDoc,
  ids: readonly string[],
  key: string,
  value: GridValue,
  phase: "preview" | "commit" = "commit",
  reserved?: ReadonlySet<string>,
  elsewhere?: ProjectNames,
  laidOut?: LaidOut,
): WindowDoc {
  const stateKey = parseStatePropertyKey(key);
  if (stateKey) return applyStateEdit(doc, ids, stateKey, value, phase);
  const mobileKey = basePropertyKey(key);
  if (mobileKey !== null) {
    const spec = specsFor(types, doc, ids).find((candidate) => candidate.key === mobileKey);
    if (!spec || !canOverrideOnMobile(spec) || selectedControls(doc, ids).length > 1) return doc;
    const effective = withMobileOverrides(doc);
    const edited = applyPropertyEdit(
      types,
      effective,
      ids,
      mobileKey,
      value,
      phase,
      reserved,
      elsewhere,
      laidOut,
    );
    const id = itemAt(selectedControls(doc, ids), 0)?.id ?? null;
    const control = id === null ? null : (controlById(edited, id) ?? null);
    let out = setMobileOverride(doc, id, mobileKey, storedMobileValue(edited, control, mobileKey));
    if (spec.exclusive && id !== null)
      for (const peer of edited.controls) {
        if (peer.id === id) continue;
        const before = controlById(effective, peer.id) ?? null;
        if (readProp(effective, before, mobileKey) !== readProp(edited, peer, mobileKey))
          out = setMobileOverride(
            out,
            peer.id,
            mobileKey,
            storedMobileValue(edited, peer, mobileKey),
          );
      }
    return out;
  }
  const specs = specsFor(types, doc, ids);
  const spec = specs.find((p) => p.key === key);
  if (!spec) return doc;
  if (spec.kind === "readonly")
    throw new PropertyEditError(`${spec.label} is read-only here. ${spec.description}`);
  let next = coerce(spec, value, phase !== "preview");
  const controls = selectedControls(doc, ids);
  // A grid's Row Sizes are shares: text the Box would refuse is never stored
  // (a half-typed preview is just not applied).
  if (
    spec.kind === "text" &&
    spec.format === "tracks" &&
    controls.length &&
    typeof next === "string"
  ) {
    try {
      parseFrTracks(next);
      // Stored single-spaced, as the Box keeps it ("1  2 " is "1 2").
      if (phase !== "preview") next = next.trim().split(/\s+/).join(" ");
    } catch (error) {
      if (phase === "preview") return doc;
      throw new PropertyEditError((error as Error).message);
    }
  }
  const event = eventOfKey(key);
  if (event !== null && next === NEW_HANDLER)
    throw new PropertyEditError("Name the new handler first.");
  if (!controls.length) {
    if (event !== null) return setFormHandler(doc, event, next === "" ? null : String(next));
    if (key === "name") return renameForm(doc, String(next), reserved, elsewhere);
    // A UserControl's public face (F15.3): its text form, checked.
    if (doc.form.userControl && (key === "exposed" || key === "raises" || key === "slots")) {
      const parsed =
        key === "exposed"
          ? parseExposed(types, doc, String(next))
          : key === "raises"
            ? parseRaises(String(next))
            : parseSlots(doc, String(next));
      if (typeof parsed === "string") throw new PropertyEditError(parsed);
      return setFormProp(doc, key, parsed as never);
    }
    if (key === "initialFocus") {
      return setFormProp(doc, "initialFocus", next === "" || next === null ? null : String(next));
    }
    // Every other window row is the WindowSpec field of the same name; `coerce`
    // has checked the value against its row (an enum's options, a colour).
    return setFormProp(doc, key as FormPropKey, next as never);
  }
  if (event !== null) {
    return setHandler(
      types,
      doc,
      controls.map((c) => c.id),
      event,
      next === "" ? null : String(next),
    );
  }
  let out = doc;
  for (const control of controls) {
    switch (key) {
      case "name":
        out = renameControl(out, control.id, String(next));
        break;
      case "left":
        out = resizeControl(out, control.id, { ...control, x: Number(next) });
        break;
      case "top":
        out = resizeControl(out, control.id, { ...control, y: Number(next) });
        break;
      case "width":
        out = resizeControl(out, control.id, { ...control, width: Number(next) });
        break;
      case "height":
        out = resizeControl(out, control.id, { ...control, height: Number(next) });
        break;
      case "widthSizing":
      case "heightSizing": {
        // Back to Fixed keeps the size the layout gave it (Figma).
        const axis = key === "widthSizing" ? "width" : "height";
        if (next === "fixed" && axisMode(control.props, axis) !== "fixed") {
          const size = asLaidOut(control, laidOut)[axis];
          const current = controlById(out, control.id);
          if (!current) throw new PropertyEditError(`Missing resized control: ${control.id}`);
          out = resizeControl(out, control.id, { ...current, [axis]: size });
        }
        out = setProp(out, control.id, key, next);
        break;
      }
      case "tabIndex":
        // VB6 renumbers the rest around the new place.
        out = setTabIndex(out, control.id, Number(next));
        break;
      case "font": {
        const font = parsePropertyFont(next);
        const size = Math.max(6, Math.min(96, Math.round(font.size)));
        const text = new Font(font.family, size, font.bold, font.italic, font.underline).toString();
        out = setProp(out, control.id, "font", text);
        break;
      }
      default: {
        // An insets row keeps its shortest CSS-style text ("12 14"), and
        // refuses text that names no insets.
        if (spec.kind === "insets" && typeof next === "string") {
          const insets = Insets.parse(next);
          if (!insets)
            throw new PropertyEditError(`"${next}" is not one to four numbers of pixels.`);
          next = insets.toString();
        }
        // A derived row left empty (text) or at what the control's other rows
        // give it is unset, not stored: it keeps following them (and does not
        // show as changed).
        const derived = derivedDefault(controlById(out, control.id) ?? control, key);
        out =
          derived !== undefined && (next === derived || (spec.kind === "text" && next === ""))
            ? removeProp(out, control.id, key)
            : setProp(out, control.id, key, next);
        // An exclusive boolean (Button Default/Cancel per form, RadioButton
        // Value per container): setting it clears it on the rest of its set.
        if (spec.exclusive && next === true)
          for (const other of exclusivePeers(out, control, spec.exclusive))
            out = setProp(out, other.id, key, false);
      }
    }
  }
  // resizeControl / setFormProp clamp on their own. A preview that would
  // come back as a different number is not applied, so the field can keep
  // the digits the user has typed so far.
  if (phase === "preview") {
    const echoed = readProp(out, selectedControls(out, ids)[0] ?? null, key);
    if (echoed !== next) return doc;
  }
  return out;
}

/** The row type-to-edit lands on: the sticky key when it is text-shaped,
 *  else Text, else the first text-shaped row, else nothing. */
export function typeToEditKey(specs: readonly PropSpec[], sticky: string | null): string | null {
  const textual = (p: PropSpec) =>
    p.kind === "text" || p.kind === "multiline" || p.kind === "number";
  // Typing never renames anything: (Name) is not a type-to-edit target.
  const stickySpec = sticky === "name" ? undefined : specs.find((p) => p.key === sticky);
  if (stickySpec && textual(stickySpec)) return stickySpec.key;
  // The control's text is what typing means (never the Name): its Text,
  // a field's Value, a Frame's Title.
  for (const key of ["text", "value", "title"])
    if (specs.some((p) => p.key === key && textual(p))) return key;
  return specs.find(textual)?.key ?? null;
}
