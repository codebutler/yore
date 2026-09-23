// Wrench form model — pure, bun-tested, no DOM/VFS at load.
//
// One form of a project (project-model.ts holds the file: forms, modules,
// startup). A version-2 file was one form, as below; a version-3 project
// stores each form as this record plus an `id`.
// `id` is stable identity (selection, retention, undo); `name` is the
// user-facing + code-facing identifier. Array order is z-order.
//
//   { "version": 2,
//     "form": { "name": "Form1", "caption": "Form1", "width": 480, "height": 320,
//               "borderStyle": "sizable", "controlBox": true, "minButton": true,
//               "maxButton": true, "backColor": null, "locked": false },
//     "controls": [ { "id", "type", "name", "x", "y", "width", "height",
//                     "tabIndex", "locked"?, "hidden"?, "props": { … } } ],
//     "code": "class Form1 is Form {\n}\n" }
//
// Every edit operation is `(doc, …) => doc`: the result is a new document, but
// every control the operation did not touch is the SAME object as before, so a
// store can hand identity-retained rows to `each()` / `DesignSurface`.

import { controlType, CONTROL_TYPES } from "./controls/registry.ts";
import { PRELUDE_CLASS_NAMES } from "./object-model.ts";

/** 2: frame fields (borderStyle, controlBox, minButton, maxButton). 1 is still
 *  read: it carried `resizable` instead, and an older Wrench would treat a
 *  version-1 file that omitted `resizable` as sizable and drop the frame. */
export const FORM_VERSION = 2 as const;
/** The desktop's cell size — VB's dotted grid, in pixels (no twips). */
export const GRID = 10;
export const SAVE_DEBOUNCE_MS = 400;
/** A form cannot shrink below this (the surface grip would otherwise hide
 *  every control behind a 10×10 artboard). */
export const FORM_MIN = { width: 100, height: 60 } as const;
export const DEFAULT_FORM_SIZE = { width: 480, height: 320 } as const;

/** Inside a Wren method a lowercase bare identifier is a getter send to
 *  `this`; a capitalized one resolves as a module variable — which is how
 *  `Text1` reaches the control object. So names must start uppercase. */
export const NAME_RE = /^[A-Z][A-Za-z0-9_]*$/;

export type PropValue = string | number | boolean | null;

/** VB6's form BorderStyle: 0 None, 1 Fixed Single, 2 Sizable, 3 Fixed
 *  Dialog, 4 Fixed ToolWindow. */
export type FormBorderStyle = "none" | "fixed" | "sizable" | "dialog" | "tool";
export const FORM_BORDER_STYLES: readonly FormBorderStyle[] = [
  "none",
  "fixed",
  "sizable",
  "dialog",
  "tool",
];

export function isFormBorderStyle(value: unknown): value is FormBorderStyle {
  return FORM_BORDER_STYLES.includes(value as FormBorderStyle);
}

/** Where the run window opens (VB6 StartUpPosition): "center" the screen,
 *  "manual" at the form's Left/Top (Form Layout's drag), or the desktop's
 *  own "default" cascade. */
export type FormStartPosition = "manual" | "center" | "default";
export const FORM_START_POSITIONS: readonly FormStartPosition[] = ["manual", "center", "default"];

export function isFormStartPosition(value: unknown): value is FormStartPosition {
  return FORM_START_POSITIONS.includes(value as FormStartPosition);
}

export interface FormSpec {
  readonly name: string;
  readonly caption: string;
  /** Client area, px. */
  readonly width: number;
  readonly height: number;
  /** The run window's frame; the designer draws the same frame around the form. */
  readonly borderStyle: FormBorderStyle;
  /** Whether the titlebar has its buttons at all (VB6 ControlBox). */
  readonly controlBox: boolean;
  readonly minButton: boolean;
  readonly maxButton: boolean;
  /** null = theme. */
  readonly backColor: string | null;
  /** Format ▸ Lock Controls: the designer will not move or resize controls. */
  readonly locked: boolean;
  /** Where the run window opens; Left/Top apply when it is "manual". */
  readonly startPosition: FormStartPosition;
  /** The run window's frame position on the desktop, px (StartUpPosition
   *  manual; Form Layout writes them). */
  readonly left: number;
  readonly top: number;
}

export interface ControlSpec {
  readonly id: string;
  readonly type: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly tabIndex: number;
  /** Design time only: the designer will not move or resize this control
   *  (the Outline's per-row lock; Format ▸ Lock Controls locks them all). */
  readonly locked?: boolean;
  /** Design time only: not drawn on the designer and not selectable there
   *  (the Outline's eye). The run-time `visible` property is separate. */
  readonly hidden?: boolean;
  readonly props: Readonly<Record<string, PropValue>>;
}

export interface FormDoc {
  readonly version: typeof FORM_VERSION;
  readonly form: FormSpec;
  readonly controls: readonly ControlSpec[];
  /** The form's whole Wren module. */
  readonly code: string;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export class FormParseError extends Error {
  override readonly name = "FormParseError";
}

export function defaultCode(formName: string): string {
  return `class ${formName} is Form {\n}\n`;
}

export function blankForm(): FormDoc {
  return {
    version: FORM_VERSION,
    form: {
      name: "Form1",
      caption: "Form1",
      width: DEFAULT_FORM_SIZE.width,
      height: DEFAULT_FORM_SIZE.height,
      borderStyle: "sizable",
      controlBox: true,
      minButton: true,
      maxButton: true,
      backColor: null,
      locked: false,
      startPosition: "center",
      left: 0,
      top: 0,
    },
    controls: [],
    code: defaultCode("Form1"),
  };
}

// ── Naming ────────────────────────────────────────────────────────────────

/** `Button1`, `Button2`, … — the first free ordinal for the type's prefix,
 *  counting every existing name (any type) so two types sharing a prefix
 *  can never collide. */
export function nextName(
  type: string,
  controls: readonly Pick<ControlSpec, "name">[],
  elsewhere: Iterable<string> = [],
): string {
  const prefix = controlType(type).namePrefix;
  const taken = new Set([...controls.map((c) => c.name), ...elsewhere]);
  for (let n = 1; ; n++) {
    const name = `${prefix}${n}`;
    if (!taken.has(name)) return name;
  }
}

const NO_NAMES: ReadonlySet<string> = new Set();
const NOWHERE: ReadonlyMap<string, string> = new Map();

/** Names code already uses at run time: the prelude's classes (every control
 *  type's plain name, `Form`, `Control`, the VB dialogs), `Me`, and the Wren
 *  core and stdlib classes. A control or form named one of these would
 *  collide with that declaration when the form runs. */
export const RESERVED_NAMES: ReadonlySet<string> = new Set([
  ...CONTROL_TYPES.map((t) => t.label),
  ...PRELUDE_CLASS_NAMES,
  "FormObject",
  "WrenchHost_",
  "Me",
  // Wren core
  "Bool",
  "Class",
  "Fiber",
  "Fn",
  "List",
  "Map",
  "Null",
  "Num",
  "Object",
  "Range",
  "Sequence",
  "String",
  "System",
  // pc's Wren stdlib (every class its bootstrap declares)
  "App",
  "ArgumentError",
  "Bus",
  "BusDispatch_",
  "Clipboard",
  "Dialog",
  "Ensure",
  "Error",
  "FolderAction",
  "FolderActionHandle_",
  "Helper",
  "Host",
  "JSON",
  "JSONParser",
  "JSONScanner",
  "JSONStringifier",
  "RawHost_",
  "Runtime",
  "Time",
  "Token",
  "VFS",
  "Win",
]);

/** Names the rest of a project already uses → what uses each ("a control on
 *  Form2", "the module Store"). A project compiles into ONE Wren module, so a
 *  control, form, or module class name is one module-level name everywhere. */
export type ProjectNames = ReadonlyMap<string, string>;

/** A readable reason the name is unusable, or null when it is fine. */
export function validateName(
  name: string,
  controls: readonly ControlSpec[],
  selfId: string | null = null,
  formName: string | null = null,
  reserved: ReadonlySet<string> = NO_NAMES,
  elsewhere: ProjectNames = NOWHERE,
): string | null {
  if (!NAME_RE.test(name))
    return "Names start with a capital letter and use only letters, digits, and underscores.";
  if (RESERVED_NAMES.has(name)) return `${name} is already a name in Wren code.`;
  if (reserved.has(name))
    return `${name} is the scripting class of an app (${name}.<verb>), so code could not reach a control by that name.`;
  if (formName !== null && name === formName) return `${name} is the form's name.`;
  if (controls.some((c) => c.name === name && c.id !== selfId))
    return `There is already a control named ${name}.`;
  const other = elsewhere.get(name);
  if (other) return `${name} is already ${other} in this project.`;
  return null;
}

/** Rename the form (its class in code follows through the store). */
export function renameForm(
  doc: FormDoc,
  name: string,
  reserved: ReadonlySet<string> = NO_NAMES,
  elsewhere: ProjectNames = NOWHERE,
): FormDoc {
  if (name === doc.form.name) return doc;
  const reason = validateName(name, doc.controls, null, null, reserved, elsewhere);
  if (reason) throw new Error(reason);
  return { ...doc, form: { ...doc.form, name } };
}

export function renameControl(
  doc: FormDoc,
  id: string,
  name: string,
  reserved: ReadonlySet<string> = NO_NAMES,
  elsewhere: ProjectNames = NOWHERE,
): FormDoc {
  const reason = validateName(name, doc.controls, id, doc.form.name, reserved, elsewhere);
  if (reason) throw new Error(reason);
  return mapControl(doc, id, (c) => (c.name === name ? c : { ...c, name }));
}

// ── Geometry helpers ──────────────────────────────────────────────────────

function clampRect(rect: Rect, type: string, form: FormSpec): Rect {
  const min = controlType(type).minSize;
  const width = Math.max(min.width, Math.min(rect.width, form.width));
  const height = Math.max(min.height, Math.min(rect.height, form.height));
  const x = Math.max(0, Math.min(rect.x, form.width - width));
  const y = Math.max(0, Math.min(rect.y, form.height - height));
  return { x, y, width, height };
}

function sameRect(a: Rect, b: Rect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function mapControl(doc: FormDoc, id: string, fn: (c: ControlSpec) => ControlSpec): FormDoc {
  let changed = false;
  const controls = doc.controls.map((c) => {
    if (c.id !== id) return c;
    const next = fn(c);
    if (next !== c) changed = true;
    return next;
  });
  return changed ? { ...doc, controls } : doc;
}

/** The controls in Tab order (TabIndex, then z-order for ties). */
export function tabOrder(doc: FormDoc): ControlSpec[] {
  return doc.controls
    .map((c, z) => ({ c, z }))
    .sort((a, b) => a.c.tabIndex - b.c.tabIndex || a.z - b.z)
    .map(({ c }) => c);
}

/** Give one control a place in the Tab order and renumber every control
 *  0…n-1 around it, as VB6 does when TabIndex is set. Components (Timer)
 *  take part too: VB6 numbers them, and the runtime skips what cannot take
 *  the focus. */
export function setTabIndex(doc: FormDoc, id: string, index: number): FormDoc {
  const ordered = tabOrder(doc);
  const at = ordered.findIndex((c) => c.id === id);
  if (at < 0) return doc;
  const [moved] = ordered.splice(at, 1);
  ordered.splice(Math.max(0, Math.min(Math.round(index), ordered.length)), 0, moved!);
  const next = new Map(ordered.map((c, i) => [c.id, i]));
  if (doc.controls.every((c) => c.tabIndex === next.get(c.id))) return doc;
  return {
    ...doc,
    controls: doc.controls.map((c) =>
      c.tabIndex === next.get(c.id) ? c : { ...c, tabIndex: next.get(c.id)! },
    ),
  };
}

export function controlById(doc: FormDoc, id: string): ControlSpec | undefined {
  return doc.controls.find((c) => c.id === id);
}

export function newControlId(): string {
  return "c_" + Math.random().toString(36).slice(2, 10);
}

// ── Edit operations ───────────────────────────────────────────────────────

export interface AddControlOptions {
  /** Omit width/height (a click-to-place) to take the type's default size. */
  readonly rect: { x: number; y: number; width?: number; height?: number };
  readonly id?: string;
  /** Names other forms and modules of the project already use. */
  readonly taken?: Iterable<string>;
}

/** Appends a control of `type` on top (last = frontmost), named by `nextName`,
 *  sized to the type's default when the rect carries no size, clamped to the
 *  form and the type's minimum. */
export function addControl(
  doc: FormDoc,
  type: string,
  options: AddControlOptions,
): { doc: FormDoc; control: ControlSpec } {
  const kind = controlType(type);
  const name = nextName(type, doc.controls, options.taken);
  const rect = clampRect(
    {
      x: options.rect.x,
      y: options.rect.y,
      width: options.rect.width ?? kind.defaultSize.width,
      height: options.rect.height ?? kind.defaultSize.height,
    },
    type,
    doc.form,
  );
  const control: ControlSpec = {
    id: options.id ?? newControlId(),
    type,
    name,
    ...rect,
    tabIndex: doc.controls.length,
    props: kind.defaultProps(name),
  };
  return { doc: { ...doc, controls: [...doc.controls, control] }, control };
}

export function moveControls(
  doc: FormDoc,
  ids: readonly string[],
  dx: number,
  dy: number,
): FormDoc {
  if ((!dx && !dy) || !ids.length) return doc;
  const wanted = new Set(ids);
  let changed = false;
  const controls = doc.controls.map((c) => {
    if (!wanted.has(c.id)) return c;
    const rect = clampRect({ ...c, x: c.x + dx, y: c.y + dy }, c.type, doc.form);
    if (sameRect(rect, c)) return c;
    changed = true;
    return { ...c, ...rect };
  });
  return changed ? { ...doc, controls } : doc;
}

export function resizeControl(doc: FormDoc, id: string, rect: Rect): FormDoc {
  return mapControl(doc, id, (c) => {
    const next = clampRect(rect, c.type, doc.form);
    return sameRect(next, c) ? c : { ...c, ...next };
  });
}

export function deleteControls(doc: FormDoc, ids: readonly string[]): FormDoc {
  const wanted = new Set(ids);
  const controls = doc.controls.filter((c) => !wanted.has(c.id));
  if (controls.length === doc.controls.length) return doc;
  // tabIndex stays dense so a later control keeps its keyboard order.
  return {
    ...doc,
    controls: controls.map((c, i) => (c.tabIndex === i ? c : { ...c, tabIndex: i })),
  };
}

export function setProp(doc: FormDoc, id: string, key: string, value: PropValue): FormDoc {
  return mapControl(doc, id, (c) =>
    c.props[key] === value ? c : { ...c, props: { ...c.props, [key]: value } },
  );
}

export type FormPropKey = keyof FormSpec;

/** Width/height are clamped to `FORM_MIN`; controls that no longer fit are
 *  pulled back inside (a form never hides a control off its edge). */
export function setFormProp<K extends FormPropKey>(
  doc: FormDoc,
  key: K,
  value: FormSpec[K],
): FormDoc {
  let next = value;
  if (key === "width" || key === "height") {
    const floor = key === "width" ? FORM_MIN.width : FORM_MIN.height;
    const n = Math.round(Number(value));
    next = Math.max(floor, Number.isFinite(n) ? n : floor) as FormSpec[K];
  }
  if (doc.form[key] === next) return doc;
  const form = { ...doc.form, [key]: next };
  if (key !== "width" && key !== "height") return { ...doc, form };
  const controls = doc.controls.map((c) => {
    const rect = clampRect(c, c.type, form);
    return sameRect(rect, c) ? c : { ...c, ...rect };
  });
  return { ...doc, form, controls };
}

export function setCode(doc: FormDoc, code: string): FormDoc {
  return doc.code === code ? doc : { ...doc, code };
}

// ── Z-order ───────────────────────────────────────────────────────────────
// Array order is z-order (last = frontmost). TabIndex is independent of it,
// as in VB6, so neither operation touches it.

/** Moves the controls so they sit at `index` in the stack of the controls
 *  that are NOT moving, keeping their relative order. Out-of-range indexes
 *  clamp to the bottom (0) or top (the rest's length). */
export function placeInStack(doc: FormDoc, ids: readonly string[], index: number): FormDoc {
  const wanted = new Set(ids);
  const moving = doc.controls.filter((c) => wanted.has(c.id));
  if (!moving.length) return doc;
  const rest = doc.controls.filter((c) => !wanted.has(c.id));
  const at = Math.max(0, Math.min(rest.length, Math.trunc(index)));
  const controls = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
  return controls.every((c, i) => c === doc.controls[i]) ? doc : { ...doc, controls };
}

/** Moves the controls to the top of the stack, keeping their relative order. */
export function bringToFront(doc: FormDoc, ids: readonly string[]): FormDoc {
  return placeInStack(doc, ids, doc.controls.length);
}

/** Moves the controls to the bottom of the stack, keeping their relative order. */
export function sendToBack(doc: FormDoc, ids: readonly string[]): FormDoc {
  return placeInStack(doc, ids, 0);
}

// ── Design-time flags (the Outline's lock and eye) ────────────────────────

export type DesignFlag = "locked" | "hidden";

export function setDesignFlag(doc: FormDoc, id: string, flag: DesignFlag, on: boolean): FormDoc {
  return mapControl(doc, id, (c) => {
    if ((c[flag] === true) === on) return c;
    const { [flag]: _was, ...rest } = c;
    return on ? { ...rest, [flag]: true } : rest;
  });
}

/** Whether the designer may move or resize the control. */
export function isLocked(doc: FormDoc, control: ControlSpec): boolean {
  return doc.form.locked || control.locked === true;
}

// ── Outline ───────────────────────────────────────────────────────────────

export interface OutlineEntry {
  readonly control: ControlSpec;
  readonly children: readonly OutlineEntry[];
}

/** The form's controls as a tree, each level in z-order (bottom first,
 *  topmost last — the array's order, so a row's index is its stack
 *  position). `parentOf` names a control's container; a missing or unknown
 *  parent, or one that would make a cycle, puts the control at the top
 *  level. Every control appears exactly once. */
export function outlineTree(
  controls: readonly ControlSpec[],
  parentOf: (control: ControlSpec) => string | null = () => null,
): OutlineEntry[] {
  const byId = new Map(controls.map((c) => [c.id, c]));
  const parent = new Map<string, string | null>();
  for (const control of controls) {
    let up = parentOf(control);
    if (up !== null && (!byId.has(up) || up === control.id)) up = null;
    parent.set(control.id, up);
  }
  // A cycle (A in B, B in A) has no root: lift the first member it reaches.
  for (const control of controls) {
    const seen = new Set<string>([control.id]);
    let cursor = parent.get(control.id) ?? null;
    while (cursor !== null) {
      if (seen.has(cursor)) {
        parent.set(control.id, null);
        break;
      }
      seen.add(cursor);
      cursor = parent.get(cursor) ?? null;
    }
  }
  const build = (container: string | null): OutlineEntry[] =>
    controls
      .filter((c) => parent.get(c.id) === container)
      .map((control) => ({ control, children: build(control.id) }));
  return build(null);
}

/** Writes new geometry for several controls at once (a Format command's
 *  result). Values are rounded to whole pixels, then clamped to the form and
 *  each type's minimum like any other move or resize. */
export function applyRects(
  doc: FormDoc,
  rects: readonly ({ readonly id: string } & Rect)[],
): FormDoc {
  const byId = new Map(rects.map((r) => [r.id, r]));
  let changed = false;
  const controls = doc.controls.map((c) => {
    const r = byId.get(c.id);
    if (!r) return c;
    const rect = clampRect(
      {
        x: Math.round(r.x),
        y: Math.round(r.y),
        width: Math.round(r.width),
        height: Math.round(r.height),
      },
      c.type,
      doc.form,
    );
    if (sameRect(rect, c)) return c;
    changed = true;
    return { ...c, ...rect };
  });
  return changed ? { ...doc, controls } : doc;
}

// ── Serialization ─────────────────────────────────────────────────────────

const PROP_ORDER = [
  "caption",
  "text",
  "value",
  "enabled",
  "visible",
  "toolTip",
  "tag",
  "foreColor",
  "backColor",
  "fontName",
  "fontSize",
  "fontBold",
  "fontItalic",
  "fontUnderline",
] as const;

function orderedProps(props: Readonly<Record<string, PropValue>>): Record<string, PropValue> {
  const out: Record<string, PropValue> = {};
  for (const key of PROP_ORDER) if (key in props) out[key] = props[key];
  for (const key of Object.keys(props).sort()) if (!(key in out)) out[key] = props[key];
  return out;
}

/** The form as a plain object in stable key order (so version-history diffs
 *  are line-clean). A project file (project-model.ts) writes one per form. */
export function formRecord(doc: FormDoc): Record<string, unknown> {
  return {
    form: {
      name: doc.form.name,
      caption: doc.form.caption,
      width: doc.form.width,
      height: doc.form.height,
      borderStyle: doc.form.borderStyle,
      controlBox: doc.form.controlBox,
      minButton: doc.form.minButton,
      maxButton: doc.form.maxButton,
      backColor: doc.form.backColor,
      locked: doc.form.locked,
      startPosition: doc.form.startPosition,
      left: doc.form.left,
      top: doc.form.top,
    },
    controls: doc.controls.map((c) => ({
      id: c.id,
      type: c.type,
      name: c.name,
      x: c.x,
      y: c.y,
      width: c.width,
      height: c.height,
      tabIndex: c.tabIndex,
      // Written only when set, so a project that never used them is unchanged.
      ...(c.locked ? { locked: true } : {}),
      ...(c.hidden ? { hidden: true } : {}),
      props: orderedProps(c.props),
    })),
    code: doc.code,
  };
}

/** A version-2 single-form body: stable key order, two-space indent,
 *  trailing newline. Wrench now saves projects (project-model.ts); this is
 *  the format old files carry, kept for the migration tests. */
export function serializeForm(doc: FormDoc): string {
  return JSON.stringify({ version: doc.version, ...formRecord(doc) }, null, 2) + "\n";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function num(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new FormParseError(`${what} must be a number.`);
  return value;
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** A missing or non-hex colour is the theme, so paint never sees a bad string. */
function formBackColor(value: unknown): string | null {
  if (value == null) return null;
  const text = str(value, "form.backColor");
  return HEX_COLOR.test(text) ? text : null;
}

function str(value: unknown, what: string): string {
  if (typeof value !== "string") throw new FormParseError(`${what} must be a string.`);
  return value;
}

function propValue(value: unknown, what: string): PropValue {
  if (value === null || ["string", "number", "boolean"].includes(typeof value))
    return value as PropValue;
  throw new FormParseError(`${what} must be a string, number, boolean, or null.`);
}

function parseControl(raw: unknown, index: number): ControlSpec {
  const at = `controls[${index}]`;
  if (!isRecord(raw)) throw new FormParseError(`${at} must be an object.`);
  const type = str(raw.type, `${at}.type`);
  if (!CONTROL_TYPES.some((k) => k.type === type))
    throw new FormParseError(
      `Unknown control type "${type}" at ${at}. This file may need a newer Wrench.`,
    );
  const kind = controlType(type);
  const props: Record<string, PropValue> = {};
  const rawProps = raw.props ?? {};
  if (!isRecord(rawProps)) throw new FormParseError(`${at}.props must be an object.`);
  for (const [key, value] of Object.entries(rawProps))
    props[key] = propValue(value, `${at}.props.${key}`);
  const name = str(raw.name, `${at}.name`);
  return {
    id: str(raw.id, `${at}.id`),
    type,
    name,
    x: num(raw.x, `${at}.x`),
    y: num(raw.y, `${at}.y`),
    width: num(raw.width, `${at}.width`),
    height: num(raw.height, `${at}.height`),
    tabIndex: typeof raw.tabIndex === "number" ? raw.tabIndex : index,
    ...(raw.locked === true ? { locked: true } : {}),
    ...(raw.hidden === true ? { hidden: true } : {}),
    props: { ...kind.defaultProps(name), ...props },
  };
}

/** Validates and migrates by `version`. An empty body is a blank Form1 (the
 *  manifest's `defaultRecord` and the draft body both start empty so the
 *  registry-loaded manifest stays import-light). */
export function parseForm(text: string): FormDoc {
  if (!text.trim()) return blankForm();
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new FormParseError(`Not a Wrench project: ${(err as Error).message}`);
  }
  if (!isRecord(raw)) throw new FormParseError("Not a Wrench project: the body is not an object.");
  const version = raw.version;
  // Version 1 migrates in place below. Anything else is a different document.
  if (version !== 1 && version !== FORM_VERSION)
    throw new FormParseError(
      `Unsupported Wrench project version ${String(version)} (this Wrench reads version ${FORM_VERSION}).`,
    );
  return parseFormRecord(raw);
}

/** One form's fields (`form`, `controls`, `code`) off a parsed record — a
 *  version 1/2 body, or one entry of a project's `forms`. `at` prefixes the
 *  error paths ("forms[1].") so a project error says which form. */
export function parseFormRecord(raw: Record<string, unknown>, at = ""): FormDoc {
  if (!isRecord(raw.form)) throw new FormParseError(`${at}form must be an object.`);
  const blank = blankForm().form;
  const form: FormSpec = {
    name: str(raw.form.name ?? blank.name, "form.name"),
    caption: str(raw.form.caption ?? blank.caption, "form.caption"),
    width: Math.max(FORM_MIN.width, num(raw.form.width ?? blank.width, "form.width")),
    height: Math.max(FORM_MIN.height, num(raw.form.height ?? blank.height, "form.height")),
    // Files from before BorderStyle carried `resizable`; false was a fixed frame.
    borderStyle: isFormBorderStyle(raw.form.borderStyle)
      ? raw.form.borderStyle
      : raw.form.resizable === false
        ? "fixed"
        : blank.borderStyle,
    controlBox: raw.form.controlBox !== false,
    minButton: raw.form.minButton !== false,
    maxButton: raw.form.maxButton !== false,
    backColor: formBackColor(raw.form.backColor),
    locked: raw.form.locked === true,
    // Files from before Form Layout opened centred (F4's run window).
    startPosition: isFormStartPosition(raw.form.startPosition)
      ? raw.form.startPosition
      : blank.startPosition,
    left: typeof raw.form.left === "number" && Number.isFinite(raw.form.left) ? raw.form.left : 0,
    top: typeof raw.form.top === "number" && Number.isFinite(raw.form.top) ? raw.form.top : 0,
  };
  if (!NAME_RE.test(form.name))
    throw new FormParseError(`form.name "${form.name}" is not a valid name.`);
  const rawControls = raw.controls ?? [];
  if (!Array.isArray(rawControls)) throw new FormParseError("controls must be an array.");
  const controls = rawControls.map(parseControl);
  const ids = new Set<string>();
  for (const c of controls) {
    if (ids.has(c.id)) throw new FormParseError(`Duplicate control id "${c.id}".`);
    ids.add(c.id);
  }
  const code = raw.code === undefined ? defaultCode(form.name) : str(raw.code, "code");
  return { version: FORM_VERSION, form, controls, code };
}

/**
 * Turn a VFS read into a document. An empty body is a blank Form1; a thrown
 * read is not. Callers that treat a failure as `""` will parse a blank project
 * and then save it back over the real file.
 */
export function documentFromRead(
  outcome: { ok: true; text: string } | { ok: false; error: unknown },
): { ok: true; doc: FormDoc } | { ok: false; message: string } {
  if (!outcome.ok) {
    const message = outcome.error instanceof Error ? outcome.error.message : String(outcome.error);
    return { ok: false, message: message || "The project could not be read." };
  }
  try {
    return { ok: true, doc: parseForm(outcome.text) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, message };
  }
}

// ── Presentation helpers (pure) ───────────────────────────────────────────

export function pathLabel(path: string | null | undefined): string {
  if (!path) return "Untitled.wrench";
  return path.slice(path.lastIndexOf("/") + 1);
}

/** The status-bar readout: the selection's name + geometry, or the form's. */
export function selectionLabel(doc: FormDoc, selection: readonly string[]): string {
  const selected = doc.controls.filter((c) => selection.includes(c.id));
  if (selected.length === 1) {
    const c = selected[0]!;
    return `${c.name} — ${c.x}, ${c.y} × ${c.width} × ${c.height}`;
  }
  if (selected.length > 1) return `${selected.length} controls selected`;
  return `${doc.form.name} — ${doc.form.width} × ${doc.form.height}`;
}
