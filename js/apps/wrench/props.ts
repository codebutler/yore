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

import type {
  PropertySection,
  PropertySpec as GridSpec,
  PropertyValue as GridValue,
  PropertyValues as GridValues,
} from "../../../sdk/gui/toolkit.ts";
import { formatPropertyFont, parsePropertyFont } from "../../../sdk/gui/property-font.ts";
import { FONT_FAMILIES, HEX_COLOR } from "../../wrench-runtime/controls/appearance.ts";
import {
  controlType,
  type PropSpec,
  type PropValue,
} from "../../wrench-runtime/controls/registry.ts";
import {
  blankForm,
  isFormBorderStyle,
  isFormStartPosition,
  renameControl,
  renameForm,
  resizeControl,
  setFormProp,
  setProp,
  setTabIndex,
  setHandler,
  type ControlSpec,
  type FormDoc,
  type ProjectNames,
  controlById,
  exclusivePeers,
  flowOfControl,
  isFlowed,
  parentOf,
} from "../../wrench-runtime/form-model.ts";
import {
  ANCHOR_OPTIONS,
  DEFAULT_ANCHOR,
  flowedSizeKeys,
  sizingOf,
} from "../../wrench-runtime/layout.ts";
import { findClass, outline } from "../../wrench-runtime/code-model.ts";

/** The form's own rows. Its name is read-only until the Code tab (F4) can
 *  rename the `class Form1 is Form` shell to match. */
export const FORM_PROPS: readonly PropSpec[] = [
  {
    key: "name",
    label: "(Name)",
    kind: "text",
    description:
      "The form's class name in code (`class Form1 is Form`). Renaming it renames the class.",
  },
  {
    key: "caption",
    label: "Caption",
    kind: "text",
    description: "The text in the form's title bar at run time.",
  },
  {
    key: "width",
    label: "Width",
    kind: "number",
    min: 100,
    description: "Width of the form's client area, in pixels.",
  },
  {
    key: "height",
    label: "Height",
    kind: "number",
    min: 60,
    description: "Height of the form's client area, in pixels.",
  },
  {
    key: "borderStyle",
    label: "BorderStyle",
    kind: "enum",
    description:
      "The form's window frame: whether it has a titlebar, can be resized, and which buttons it may show.",
    options: [
      { value: "none", label: "0 - None" },
      { value: "fixed", label: "1 - Fixed Single" },
      { value: "sizable", label: "2 - Sizable" },
      { value: "dialog", label: "3 - Fixed Dialog" },
      { value: "tool", label: "4 - Fixed ToolWindow" },
    ],
  },
  {
    key: "controlBox",
    label: "ControlBox",
    kind: "boolean",
    description:
      "Whether the form's titlebar has its close, minimize, maximize and roll-up buttons.",
  },
  {
    key: "minButton",
    label: "MinButton",
    kind: "boolean",
    description: "Whether the form has a Minimize button.",
  },
  {
    key: "maxButton",
    label: "MaxButton",
    kind: "boolean",
    description: "Whether the form has a Maximize button. A fixed frame never shows one.",
  },
  {
    key: "backColor",
    label: "BackColor",
    kind: "color",
    theme: true,
    description: "Background colour of the form. Theme follows the desktop's light/dark palette.",
  },
  {
    key: "startPosition",
    label: "StartUpPosition",
    kind: "enum",
    description:
      "Where the form's window opens when it is shown: at Left/Top (Manual — drag it in Form Layout), centred on the screen, or where the desktop puts new windows.",
    options: [
      { value: "manual", label: "0 - Manual" },
      { value: "center", label: "2 - Center Screen" },
      { value: "default", label: "3 - Windows Default" },
    ],
  },
  {
    key: "allowDrop",
    label: "AllowDrop",
    kind: "boolean",
    description:
      "Whether things can be dropped on the running form: dragged controls and files from Filer raise Form_DragOver and Form_Drop. A control with its own AllowDrop on takes what lands on it.",
  },
  {
    key: "left",
    label: "Left",
    kind: "number",
    min: 0,
    description:
      "Where the window's left edge opens on the desktop, in pixels. Setting it makes StartUpPosition Manual.",
  },
  {
    key: "top",
    label: "Top",
    kind: "number",
    min: 0,
    description:
      "Where the window's top edge opens on the desktop, in pixels. Setting it makes StartUpPosition Manual.",
  },
];

function selectedControls(doc: FormDoc, ids: readonly string[]): ControlSpec[] {
  return doc.controls.filter((c) => ids.includes(c.id));
}

// ── Placement rows (F8) ─────────────────────────────────────────────────
// A control in a Row or Column is laid out by it: Left/Top are read-only,
// Width/Height only count along what its Sizing keeps fixed, and it gets
// Sizing and Weight. Every other visual control gets Anchor.

const SIZING_SPEC: PropSpec = {
  key: "sizing",
  label: "Sizing",
  kind: "enum",
  description:
    "How the Row or Column sizes this control: Fixed keeps its Width (in a Row) or Height (in a Column); Fill takes the free space and stretches across; Grow takes a Weight share of the free space.",
  options: [
    { value: "fixed", label: "Fixed" },
    { value: "fill", label: "Fill" },
    { value: "grow", label: "Grow" },
  ],
};
const WEIGHT_SPEC: PropSpec = {
  key: "weight",
  label: "Weight",
  kind: "number",
  min: 1,
  description:
    "With Sizing = Grow: this control's share of the free space (2 takes twice what 1 takes).",
};
const ANCHOR_SPEC: PropSpec = {
  key: "anchor",
  label: "Anchor",
  kind: "enum",
  description:
    "The edges of its container (the form, a GroupBox, a PictureBox) this control keeps its distance to when the container is resized. Anchored to both left and right, it stretches.",
  options: ANCHOR_OPTIONS,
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
export function specsFor(doc: FormDoc, ids: readonly string[]): readonly PropSpec[] {
  const controls = selectedControls(doc, ids);
  if (!controls.length) return FORM_PROPS;
  const types = [...new Set(controls.map((c) => c.type))];
  let specs = controlType(types[0]!).props;
  for (const type of types.slice(1)) {
    const keys = new Set(controlType(type).props.map((p) => p.key));
    specs = specs.filter((p) => keys.has(p.key));
  }
  specs = [...placementSpecs(doc, controls, specs), ...eventSpecs(doc, controls)];
  return controls.length > 1 ? specs.filter((p) => p.key !== "name") : specs;
}

function placementSpecs(
  doc: FormDoc,
  controls: readonly ControlSpec[],
  specs: readonly PropSpec[],
): readonly PropSpec[] {
  if (!controls.every((c) => controlType(c.type).visual)) return specs;
  const flowed = controls.filter((c) => isFlowed(doc, c.id));
  if (flowed.length === controls.length) {
    const keeps = controls.map((c) =>
      flowedSizeKeys(c.props, flowOfControl(controlById(doc, parentOf(doc, c.id)!))!),
    );
    const byRow = "The Row or Column it is in places it.";
    const bySizing = "Its Sizing (and the Row's or Column's Align) decide it.";
    return [
      ...specs.map((spec) =>
        spec.key === "left" || spec.key === "top"
          ? readOnly(spec, byRow)
          : spec.key === "width" && !keeps.every((k) => k.width)
            ? readOnly(spec, bySizing)
            : spec.key === "height" && !keeps.every((k) => k.height)
              ? readOnly(spec, bySizing)
              : spec,
      ),
      SIZING_SPEC,
      WEIGHT_SPEC,
    ];
  }
  return flowed.length ? specs : [...specs, ANCHOR_SPEC];
}

// ── Events rows (F11) ───────────────────────────────────────────────────
// One row per event the selection shares: which method handles it. Blank is
// the default `<Name>_<Event>` handler; a method picked here gets one Event
// (e.sender …), so any controls — of any types — can share it. Picking for a
// multi-selection hands every selected control's event to the method.

/** An Events row's key: "on:Click". */
export const EVENT_KEY = "on:";
/** The Events rows' "New handler…" choice (the view asks for a name). */
export const NEW_HANDLER = "*new";

/** The event an Events row stands for, or null for any other row. */
export function eventOfKey(key: string): string | null {
  return key.startsWith(EVENT_KEY) ? key.slice(EVENT_KEY.length) : null;
}

/** Methods an event can be handed to: the form class's instance methods,
 *  plus any name a control already names (kept visible when its method was
 *  deleted or is not written yet). Sorted. */
export function handlerChoices(doc: FormDoc): string[] {
  const names = new Set<string>();
  for (const m of findClass(outline(doc.code), doc.form.name)?.members ?? [])
    if (m.kind === "method") names.add(m.name);
  for (const c of doc.controls)
    for (const method of Object.values(c.handlers ?? {})) names.add(method);
  return [...names].sort((a, b) => a.localeCompare(b));
}

function eventSpecs(doc: FormDoc, controls: readonly ControlSpec[]): PropSpec[] {
  const [first, ...rest] = controls;
  if (!first) return [];
  const shared = controlType(first.type).events.filter((e) =>
    rest.every((c) => controlType(c.type).events.some((o) => o.name === e.name)),
  );
  const choices = handlerChoices(doc);
  return shared.map((e) => ({
    key: EVENT_KEY + e.name,
    label: e.name,
    kind: "enum" as const,
    description: `Which method handles ${e.name}. (default) is the control's own <Name>_${e.name}(${e.params.join(", ")}). A method picked here gets one Event — e.sender, and for key and mouse events e.key, e.x, e.shift … — so several controls can share it. It runs for the user only, never when code sets a property.`,
    options: [
      { value: "", label: "(default)" },
      ...choices.map((name) => ({ value: name, label: name })),
      { value: NEW_HANDLER, label: "New handler…" },
    ],
  }));
}

/** Changes exactly when `sectionsFor` would produce a different list. */
export function sectionsSignature(doc: FormDoc, ids: readonly string[]): string {
  const controls = selectedControls(doc, ids);
  if (!controls.length) return "form";
  // The Events rows offer the form's methods.
  const choices = handlerChoices(doc).join(",");
  const types = [...new Set(controls.map((c) => c.type))].sort();
  // Where each sits decides the placement rows (and which are read-only).
  const placement = controls
    .map((c) => {
      if (!isFlowed(doc, c.id)) return "p";
      const keeps = flowedSizeKeys(c.props, flowOfControl(controlById(doc, parentOf(doc, c.id)!))!);
      return `f${keeps.width ? "w" : ""}${keeps.height ? "h" : ""}`;
    })
    .sort()
    .join("");
  return `${types.join("+")}|${controls.length > 1 ? "multi" : "one"}|${placement}|${choices}`;
}

function gridSpec(spec: PropSpec): GridSpec {
  const base = {
    key: spec.key,
    label: spec.label,
    description: spec.description,
  };
  switch (spec.kind) {
    case "number":
      return { ...base, kind: "number", min: spec.min, max: spec.max, step: spec.step };
    case "enum":
      return { ...base, kind: "enum", options: spec.options };
    case "color":
      return spec.theme ? { ...base, kind: "color", unset: "Theme" } : { ...base, kind: "color" };
    case "font":
      return { ...base, kind: "font", families: FONT_FAMILIES, minSize: 6, maxSize: 96 };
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

/** One flush alphabetical list (VB6's default view), `(Name)` pinned first. */
export function sectionsFor(specs: readonly PropSpec[]): PropertySection[] {
  const props = specs.filter((s) => eventOfKey(s.key) === null);
  const events = specs.filter((s) => eventOfKey(s.key) !== null);
  return [
    { id: "all", specs: [...props].sort(byLabel).map(gridSpec) },
    // Below the properties, in the registry's order (the default event first).
    ...(events.length ? [{ id: "events", label: "Events", specs: events.map(gridSpec) }] : []),
  ];
}

/** A stored value as the grid shows it: null (theme) colours are "". */
export function toGridValue(value: PropValue): GridValue {
  return value === null ? "" : value;
}

export function readProp(doc: FormDoc, control: ControlSpec | null, key: string): PropValue {
  if (!control) {
    const form = doc.form;
    switch (key) {
      case "name":
        return form.name;
      case "caption":
        return form.caption;
      case "width":
        return form.width;
      case "height":
        return form.height;
      case "borderStyle":
        return form.borderStyle;
      case "controlBox":
        return form.controlBox;
      case "minButton":
        return form.minButton;
      case "maxButton":
        return form.maxButton;
      case "backColor":
        return form.backColor;
      case "startPosition":
        return form.startPosition;
      case "left":
        return form.left;
      case "top":
        return form.top;
      case "allowDrop":
        return form.allowDrop;
      default:
        return null;
    }
  }
  const event = eventOfKey(key);
  if (event !== null) return control.handlers?.[event] ?? "";
  switch (key) {
    case "font":
      // The Font row stands for five stored props; it reads them as one value.
      return formatPropertyFont({
        family: String(control.props.fontName ?? ""),
        size: Number(control.props.fontSize ?? 14),
        bold: control.props.fontBold === true,
        italic: control.props.fontItalic === true,
        underline: control.props.fontUnderline === true,
      });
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
    case "sizing":
      return sizingOf(control.props);
    case "weight":
      return Number(control.props.weight ?? 1);
    case "anchor":
      return typeof control.props.anchor === "string" ? control.props.anchor : DEFAULT_ANCHOR;
    case "group":
      return typeof control.props.group === "string" ? control.props.group : "";
    default:
      return control.props[key] ?? null;
  }
}

/** Values for every spec in the selection, plus the keys where the selected
 *  controls disagree (rendered blank; an edit still applies to all). */
export function valuesFor(
  doc: FormDoc,
  ids: readonly string[],
): { values: GridValues; mixed: ReadonlySet<string> } {
  const controls = selectedControls(doc, ids);
  const specs = specsFor(doc, ids);
  const values: Record<string, GridValue> = {};
  const mixed = new Set<string>();
  const targets: (ControlSpec | null)[] = controls.length ? controls : [null];
  for (const spec of specs) {
    const first = readProp(doc, targets[0]!, spec.key);
    values[spec.key] = toGridValue(first);
    if (targets.slice(1).some((t) => readProp(doc, t, spec.key) !== first)) mixed.add(spec.key);
  }
  return { values, mixed };
}

/** Keys VB6 always shows as set (bold): the identifier and the placement a
 *  designer always writes. They get no default. */
const ALWAYS_SET = new Set(["name", "left", "top", "tabIndex"]);

/** What each row reads on a freshly created object of the selection's (first)
 *  type — the grid bolds every value that differs. A control's defaults can
 *  depend on its name (a Label's Caption starts as its name), so they are
 *  computed per object, never baked into the sections. */
export function defaultsFor(doc: FormDoc, ids: readonly string[]): GridValues {
  const specs = specsFor(doc, ids);
  const control = selectedControls(doc, ids)[0];
  const out: Record<string, GridValue> = {};
  if (!control) {
    // A blank form's settings, keeping this form's name (its Caption starts
    // as the name) and lock state.
    const form = doc.form;
    const fresh: FormDoc = {
      ...doc,
      form: { ...blankForm().form, name: form.name, caption: form.name, locked: form.locked },
    };
    for (const spec of specs)
      if (!ALWAYS_SET.has(spec.key)) out[spec.key] = toGridValue(readProp(fresh, null, spec.key));
    return out;
  }
  const kind = controlType(control.type);
  // A fresh control has every event on its default handler.
  const { handlers: _handlers, ...plain } = control;
  const fresh: ControlSpec = {
    ...plain,
    width: kind.defaultSize.width,
    height: kind.defaultSize.height,
    props: kind.defaultProps(control.name),
  };
  for (const spec of specs)
    if (!ALWAYS_SET.has(spec.key)) out[spec.key] = toGridValue(readProp(doc, fresh, spec.key));
  return out;
}

export class PropertyEditError extends Error {
  override readonly name = "PropertyEditError";
}

function coerce(spec: PropSpec, value: GridValue, clamp: boolean): PropValue {
  switch (spec.kind) {
    case "number": {
      const n = Number(value);
      if (!Number.isFinite(n)) throw new PropertyEditError(`${spec.label} must be a number.`);
      let out = Math.round(n);
      // A commit lands inside the range. A preview of a not-yet-finished
      // number (the "1" in "12") must not be rewritten to the floor, or the
      // grid echoes that floor back into the focused field.
      if (!clamp) {
        if (spec.min !== undefined && out < spec.min)
          throw new PropertyEditError(`${spec.label} is below ${spec.min}.`);
        if (spec.max !== undefined && out > spec.max)
          throw new PropertyEditError(`${spec.label} is above ${spec.max}.`);
        return out;
      }
      if (spec.min !== undefined) out = Math.max(spec.min, out);
      if (spec.max !== undefined) out = Math.min(spec.max, out);
      return out;
    }
    case "boolean":
      return value === true || value === "true";
    case "color": {
      const text = String(value).trim().toLowerCase();
      if (text === "" && spec.theme) return null;
      if (!HEX_COLOR.test(text))
        throw new PropertyEditError(`${spec.label} must be a colour like #336699.`);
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

/** One grid edit → one document. Throws `PropertyEditError` with the message
 *  the user should see (a bad name, a bad colour, a read-only row). */
export function applyPropertyEdit(
  doc: FormDoc,
  ids: readonly string[],
  key: string,
  value: GridValue,
  phase: "preview" | "commit" = "commit",
  reserved?: ReadonlySet<string>,
  elsewhere?: ProjectNames,
): FormDoc {
  const specs = specsFor(doc, ids);
  const spec = specs.find((p) => p.key === key);
  if (!spec) return doc;
  if (spec.kind === "readonly")
    throw new PropertyEditError(`${spec.label} is read-only here. ${spec.description}`);
  const next = coerce(spec, value, phase !== "preview");
  const controls = selectedControls(doc, ids);
  if (!controls.length) {
    switch (key) {
      case "name":
        return renameForm(doc, String(next), reserved, elsewhere);
      case "caption":
        return setFormProp(doc, "caption", String(next));
      case "width":
        return setFormProp(doc, "width", Number(next));
      case "height":
        return setFormProp(doc, "height", Number(next));
      case "borderStyle":
        return isFormBorderStyle(next) ? setFormProp(doc, "borderStyle", next) : doc;
      case "controlBox":
      case "minButton":
      case "maxButton":
      case "allowDrop":
        return setFormProp(doc, key, next === true);
      case "backColor":
        return setFormProp(doc, "backColor", next === null ? null : String(next));
      case "startPosition":
        return isFormStartPosition(next) ? setFormProp(doc, "startPosition", next) : doc;
      case "left":
      case "top":
        // A position only means something under Manual (VB6 switches it too).
        return setFormProp(
          setFormProp(doc, key, Math.max(0, Math.round(Number(next)))),
          "startPosition",
          "manual",
        );
      default:
        return doc;
    }
  }
  const event = eventOfKey(key);
  if (event !== null) {
    if (next === NEW_HANDLER) throw new PropertyEditError("Name the new handler first.");
    return setHandler(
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
        out = renameControl(out, control.id, String(next), reserved, elsewhere);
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
      case "tabIndex":
        // VB6 renumbers the rest around the new place.
        out = setTabIndex(out, control.id, Number(next));
        break;
      case "font": {
        const font = parsePropertyFont(next);
        out = setProp(out, control.id, "fontName", font.family);
        out = setProp(
          out,
          control.id,
          "fontSize",
          Math.max(6, Math.min(96, Math.round(font.size))),
        );
        out = setProp(out, control.id, "fontBold", font.bold);
        out = setProp(out, control.id, "fontItalic", font.italic);
        out = setProp(out, control.id, "fontUnderline", font.underline);
        break;
      }
      default:
        out = setProp(out, control.id, key, next);
        // An exclusive boolean (Button Default/Cancel per form, RadioButton
        // Value per container): setting it clears it on the rest of its set.
        if (spec.exclusive && next === true)
          for (const other of exclusivePeers(out, control, spec.exclusive))
            out = setProp(out, other.id, key, false);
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
 *  else Caption (VB6's habit), else the first text-shaped row, else nothing. */
export function typeToEditKey(specs: readonly PropSpec[], sticky: string | null): string | null {
  const textual = (p: PropSpec) =>
    p.kind === "text" || p.kind === "multiline" || p.kind === "number";
  // Typing never renames anything: (Name) is not a type-to-edit target.
  const stickySpec = sticky === "name" ? undefined : specs.find((p) => p.key === sticky);
  if (stickySpec && textual(stickySpec)) return stickySpec.key;
  if (specs.some((p) => p.key === "caption" && textual(p))) return "caption";
  // A TextBox has no Caption; its Text is what typing means (never its Name).
  if (specs.some((p) => p.key === "text" && textual(p))) return "text";
  return specs.find(textual)?.key ?? null;
}
