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
import { FONT_FAMILIES, HEX_COLOR } from "./controls/appearance.ts";
import { controlType, type PropSpec, type PropValue } from "./controls/registry.ts";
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
  type ControlSpec,
  type FormDoc,
  type ProjectNames,
} from "./form-model.ts";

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
  return controls.length > 1 ? specs.filter((p) => p.key !== "name") : specs;
}

/** Changes exactly when `sectionsFor` would produce a different list. */
export function sectionsSignature(doc: FormDoc, ids: readonly string[]): string {
  const controls = selectedControls(doc, ids);
  if (!controls.length) return "form";
  const types = [...new Set(controls.map((c) => c.type))].sort();
  return `${types.join("+")}|${controls.length > 1 ? "multi" : "one"}`;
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
  return [{ id: "all", specs: [...specs].sort(byLabel).map(gridSpec) }];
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
      default:
        return null;
    }
  }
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
  const fresh: ControlSpec = {
    ...control,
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
        // An exclusive boolean (RadioButton Value, Button Default/Cancel) is
        // one per form: setting it clears it on the rest of the type.
        if (spec.exclusive && next === true)
          for (const other of out.controls)
            if (other.type === control.type && other.id !== control.id)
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
