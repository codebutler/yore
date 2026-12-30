// Project file reading and validation; live serialization remains in the model.
import { Color, normalizeHex } from "../../std/color.ts";
import { WREN_KEYWORDS } from "../../std/wren-literal.ts";
import { checkShortcut } from "./command-shortcut.ts";
import { commandParents } from "./command-tree.ts";
import { parentMap, slotNames } from "./control-tree.ts";
import { builtinControlMetadata, controlShape } from "./controls/catalog.ts";
import { parseSpecs, type ControlSpecs } from "./spec-model.ts";
import { FORM_MEMBER_NAMES } from "./form-members.ts";
import type {
  BindSpec,
  CommandSpec,
  ControlSpec,
  ExposedProp,
  WindowDoc,
  WindowSpec,
  FormStartPosition,
  FormToolbarSpec,
  PopupSpec,
  PropValue,
  RaisedEvent,
  UserControlSlot,
} from "./form-model.ts";
import { COMMAND_BIND_KEYS } from "./names.ts";
import type { FlowProps } from "./layout.ts";
import { flowDirection, flowOf } from "./layout.ts";
import { CLASS_NAME_RE, CONTROL_NAME_RE, FormParseError, OBJECT_ID_RE } from "./names.ts";
import type { AppParam, ParamType } from "./params.ts";
import { PARAM_TYPES } from "./params.ts";
import type { StateLooks, StateName } from "./state-looks.ts";
import { isStateName, stateDebug, stateField, stateValueFits } from "./state-looks.ts";
import type { TrayItemSpec } from "./tray-model.ts";
import { parseTrayItem } from "./tray-model.ts";

/** A form cannot shrink below this (the surface grip would otherwise hide
 *  every control behind a 10×10 artboard). */
export const FORM_MIN = { width: 100, height: 60 } as const;

/** The smallest a UserControl's surface may be (F15): a control, not a window. */
export const USER_CONTROL_MIN = { width: 16, height: 16 } as const;

export const DEFAULT_FORM_SIZE = { width: 480, height: 320 } as const;

/** A stored control type: a Toolbox control's class, or a UserControl's. */
export const CONTROL_NAME_TYPE_RE = CLASS_NAME_RE;

export const FORM_START_POSITIONS: readonly FormStartPosition[] = ["center", "remember"];

export function isFormStartPosition(value: unknown): value is FormStartPosition {
  return FORM_START_POSITIONS.includes(value as FormStartPosition);
}

/** A command cannot take these names: toolbar entries and title lists use
 *  them for rules and gaps. */
export const RESERVED_COMMAND_NAMES: ReadonlySet<string> = new Set(["separator", "space"]);

export const DEFAULT_FORM_TOOLBAR: FormToolbarSpec = { entries: [], labels: "icons" };

export function defaultCode(windowName: string): string {
  return `import "gui/toolkit" for Window\n\nclass ${windowName} is Window {\n}\n`;
}

export function blankForm(): WindowDoc {
  return {
    form: {
      name: "Window1",
      text: "Window1",
      width: DEFAULT_FORM_SIZE.width,
      height: DEFAULT_FORM_SIZE.height,
      minWidth: 0,
      minHeight: 0,
      resizable: true,
      titlebar: true,
      closable: true,
      minimizable: true,
      maximizable: true,
      utility: false,
      backColor: null,
      locked: false,
      startPosition: "center",
      allowDrop: false,
      initialFocus: null,
    },
    controls: [],
    commands: [],
    titleCommands: [],
    toolbar: DEFAULT_FORM_TOOLBAR,
    popups: [],
    code: defaultCode("Window1"),
  };
}

/** Why `name` has the wrong shape for a control or command, or null. */
export function controlNameShape(name: string): string | null {
  if (!CONTROL_NAME_RE.test(name) || name.endsWith("_"))
    return "Control and command names start with a lowercase letter and use only letters, digits, and underscores (not ending in one).";
  if (WREN_KEYWORDS.has(name)) return `${name} is a word Wren reserves.`;
  if (FORM_MEMBER_NAMES.has(name))
    return `${name} is already a member of every form (this.${name}), so code could not reach a control by that name.`;
  return null;
}

// ── Shared handlers ───────────────────────────────────────────────────────

/** A method name a control's event, or a command's handler, can be handed
 *  to (a Wren identifier). */
export const HANDLER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

// ── Containers ────────────────────────────────────────────────────────────

/** The slot of its container a control sits in: `slot` when the container
 *  has it, else the container's first; null when the container (or the
 *  form) has no named slots. */
export function slotOf(
  container: ControlSpec | undefined,
  slot: string | undefined,
): string | null {
  // A UserControl's slots are its project's: keep the one stored.
  if (container && controlShape(container.type).open) return slot ?? null;
  const names = container ? slotNames(container) : [];
  if (!names.length) return null;
  return slot !== undefined && names.includes(slot) ? slot : (names[0] ?? null);
}

/** A flowing container's layout — a Box whose `flow` prop is row, column or
 *  grid, or a widget that lays its children out itself (a Toolbar); null for
 *  a placed container and any other control. */
export function flowOfControl(control: ControlSpec | undefined): FlowProps | null {
  if (!control) return null;
  const shape = controlShape(control.type);
  const direction = shape.flow ?? flowDirection(control.props, shape.flowBy);
  return direction ? flowOf(direction, control.props, shape.flowBy) : null;
}

/** A UserControl's `exposed`, `raises` and `icon` off its spec's record. */
export function parseSurface(
  raw: Record<string, unknown>,
  at: string,
): { exposed?: ExposedProp[]; raises?: RaisedEvent[]; icon?: string; slots?: UserControlSlot[] } {
  const out: {
    exposed?: ExposedProp[];
    raises?: RaisedEvent[];
    icon?: string;
    slots?: UserControlSlot[];
  } = {};
  if (raw.icon !== undefined) out.icon = str(raw.icon, `${at}icon`);
  if (raw.slots !== undefined) {
    if (!Array.isArray(raw.slots)) throw new FormParseError(`${at}slots must be a list.`);
    const slots = raw.slots.map((x, i): UserControlSlot => {
      if (!isRecord(x)) throw new FormParseError(`${at}slots[${String(i)}] must be an object.`);
      return {
        name: str(x.name, `${at}slots[${String(i)}].name`),
        control: str(x.control, `${at}slots[${String(i)}].control`),
      };
    });
    if (slots.length) out.slots = slots;
  }
  const list = (v: unknown, what: string): unknown[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v)) throw new FormParseError(`${at}${what} must be a list.`);
    return v;
  };
  const exposed = list(raw.exposed, "exposed").map((e, i): ExposedProp => {
    const where = `${at}exposed[${String(i)}]`;
    if (!isRecord(e)) throw new FormParseError(`${where} must be an object.`);
    const name = str(e.name, `${where}.name`);
    if (!HANDLER_RE.test(name)) throw new FormParseError(`${where}.name "${name}" is not a name.`);
    return {
      name,
      control: str(e.control, `${where}.control`),
      prop: str(e.prop, `${where}.prop`),
    };
  });
  const raises = list(raw.raises, "raises").map((e, i): RaisedEvent => {
    const where = `${at}raises[${String(i)}]`;
    if (!isRecord(e)) throw new FormParseError(`${where} must be an object.`);
    const name = str(e.name, `${where}.name`);
    if (!CLASS_NAME_RE.test(name))
      throw new FormParseError(`${where}.name "${name}" is not an event name (like Changed).`);
    const params = list(e.params, `raises[${String(i)}].params`).map((p, j): AppParam => {
      if (!isRecord(p))
        throw new FormParseError(`${where}.params[${String(j)}] must be an object.`);
      const type = p.type ?? "any";
      if (!(PARAM_TYPES as readonly unknown[]).includes(type))
        throw new FormParseError(
          `${where}.params[${String(j)}].type must be one of ${PARAM_TYPES.join(", ")}.`,
        );
      return { name: str(p.name, `${where}.params[${String(j)}].name`), type: type as ParamType };
    });
    return { name, params };
  });
  if (exposed.length) out.exposed = exposed;
  if (raises.length) out.raises = raises;
  return out;
}

/** A colour read from the file, as its stored text. Anything that is not a
 *  colour in the file's form is the default (null), so paint never sees a
 *  bad string and a hand-edited file still opens. */
export function colorFromYaml(value: unknown): string | null {
  if (isRecord(value)) {
    const light = typeof value.light === "string" ? normalizeHex(value.light) : null;
    const dark = typeof value.dark === "string" ? normalizeHex(value.dark) : null;
    if (!light || !dark) return null;
    const pair = Color.adaptive(light, dark);
    if (value.opacity === undefined) return pair.toString();
    const opacity = value.opacity;
    if (typeof opacity !== "number" || !Number.isFinite(opacity) || opacity < 0 || opacity > 1)
      return null;
    return pair.withOpacity(opacity).toString();
  }
  if (typeof value !== "string" || value.includes("/")) return null;
  return Color.parse(value)?.toString() ?? null;
}

/** The keys of a control type's colour props. */
export function colorKeys(type: string): ReadonlySet<string> {
  return new Set(
    (builtinControlMetadata(type)?.props ?? []).filter((p) => p.kind === "color").map((p) => p.key),
  );
}

export const MOBILE_FORM_KEYS = new Set<string>([
  "text",
  "width",
  "height",
  "minWidth",
  "minHeight",
  "resizable",
  "titlebar",
  "closable",
  "minimizable",
  "maximizable",
  "utility",
  "backColor",
  "startPosition",
  "allowDrop",
]);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function num(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new FormParseError(`${what} must be a number.`);
  return value;
}

/** The form's BackColor from the file (see "Colours in the file"). */
export function formBackColor(value: unknown): string | null {
  return colorFromYaml(value);
}

export function str(value: unknown, what: string): string {
  if (typeof value !== "string") throw new FormParseError(`${what} must be a string.`);
  return value;
}

export function propValue(value: unknown, what: string): PropValue {
  if (value === null || ["string", "number", "boolean"].includes(typeof value))
    return value as PropValue;
  throw new FormParseError(`${what} must be a string, number, boolean, or null.`);
}

export function parseMobile(
  raw: unknown,
  what: string,
  colors: ReadonlySet<string>,
  allowed?: ReadonlySet<string>,
): { mobile?: Record<string, PropValue> } {
  if (raw === undefined) return {};
  if (!isRecord(raw)) throw new FormParseError(`${what} must be an object.`);
  const mobile: Record<string, PropValue> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (allowed && !allowed.has(key))
      throw new FormParseError(`${what}.${key} cannot be overridden.`);
    if (!allowed && (key === "name" || key === "tabIndex" || key.startsWith("on:")))
      throw new FormParseError(`${what}.${key} cannot be overridden.`);
    mobile[key] = colors.has(key) ? colorFromYaml(value) : propValue(value, `${what}.${key}`);
    if (["left", "top", "width", "height"].includes(key)) {
      if (typeof mobile[key] !== "number" || !Number.isFinite(mobile[key]))
        throw new FormParseError(`${what}.${key} must be a number.`);
    }
    if (allowed && key !== "backColor") {
      const original = blankForm().form[key as keyof WindowSpec];
      if (typeof mobile[key] !== typeof original)
        throw new FormParseError(`${what}.${key} has the wrong value type.`);
      if (key === "startPosition" && !isFormStartPosition(mobile[key]))
        throw new FormParseError(`${what}.${key} must be a start position.`);
    }
  }
  return Object.keys(mobile).length ? { mobile } : {};
}

/** `states:` — every state and field must be a known one holding a value of
 *  its kind, so a typo is named rather than silently never applied. */
export function parseStates(raw: unknown, what: string): { states?: StateLooks } {
  if (raw === undefined) return {};
  if (!isRecord(raw)) throw new FormParseError(`${what} must be an object.`);
  const states: Partial<Record<StateName, Record<string, PropValue>>> = {};
  for (const [name, rawFields] of Object.entries(raw)) {
    if (!isStateName(name)) throw new FormParseError(`${what}.${name} is not a state.`);
    if (!isRecord(rawFields)) throw new FormParseError(`${what}.${name} must be an object.`);
    const fields: Record<string, PropValue> = {};
    for (const [key, rawValue] of Object.entries(rawFields)) {
      const field = stateField(key);
      if (!field) throw new FormParseError(`${what}.${name}.${key} is not a state field.`);
      if (rawValue === null || rawValue === undefined) continue;
      if (field.kind === "color") {
        // Like every colour in the file, a bad one is the default, not a
        // refusal: the field is dropped so a hand-edited file still opens.
        const color = colorFromYaml(rawValue);
        if (color === null) stateDebug(`${what}.${name}.${key} is not a colour; dropped.`);
        else fields[key] = color;
        continue;
      }
      if (!stateValueFits(field, rawValue as PropValue))
        throw new FormParseError(`${what}.${name}.${key} is not a valid ${field.label} value.`);
      fields[key] = rawValue as PropValue;
    }
    states[name] = fields;
  }
  return Object.keys(states).length ? { states } : {};
}

export function parseHandlers(raw: unknown, what: string): { handlers?: Record<string, string> } {
  if (raw === undefined) return {};
  if (!isRecord(raw)) throw new FormParseError(`${what} must be an object.`);
  const handlers: Record<string, string> = {};
  for (const [event, method] of Object.entries(raw)) {
    if (typeof method !== "string" || !HANDLER_RE.test(method))
      throw new FormParseError(`${what}.${event} must be a method name.`);
    handlers[event] = method;
  }
  return Object.keys(handlers).length ? { handlers } : {};
}

/** An object's id (OBJECT_ID_RE); a file with any other is refused. */
export function objectId(raw: unknown, what: string): string {
  const id = str(raw, what);
  if (!OBJECT_ID_RE.test(id))
    throw new FormParseError(
      `${what} ${JSON.stringify(id)} is not an id: letters, digits, _ and - only.`,
    );
  return id;
}

/** Every field a stored control has (form-model's `controlRecord` writes
 *  them). Any other is refused, naming it: a field this reader does not know
 *  would be dropped on the next save, taking what it held with it. */
const CONTROL_FIELDS: ReadonlySet<string> = new Set([
  "id",
  "type",
  "name",
  "x",
  "y",
  "width",
  "height",
  "tabIndex",
  "locked",
  "hidden",
  "parent",
  "slot",
  "handlers",
  "binds",
  "specs",
  "props",
  "mobile",
  "states",
]);

export function parseControl(raw: unknown, index: number): ControlSpec {
  const at = `controls[${String(index)}]`;
  if (!isRecord(raw)) throw new FormParseError(`${at} must be an object.`);
  for (const key of Object.keys(raw))
    if (!CONTROL_FIELDS.has(key))
      throw new FormParseError(
        `${at}.${key} is not a control field (${[...CONTROL_FIELDS].join(", ")}); a structured design property goes under specs.`,
      );
  const type = str(raw.type, `${at}.type`);
  // A type that is not a Toolbox control is kept as it is (F15): a
  // UserControl of the project or a library, resolved by the project's
  // registry — or none, which the designer shows as a placeholder.
  if (!CONTROL_NAME_TYPE_RE.test(type))
    throw new FormParseError(`${at}.type "${type}" is not a control type name.`);
  const builtin = builtinControlMetadata(type);
  const props: Record<string, PropValue> = {};
  const rawProps = raw.props ?? {};
  if (!isRecord(rawProps)) throw new FormParseError(`${at}.props must be an object.`);
  const colors = colorKeys(type);
  for (const [key, value] of Object.entries(rawProps))
    props[key] = colors.has(key) ? colorFromYaml(value) : propValue(value, `${at}.props.${key}`);
  const name = str(raw.name, `${at}.name`);
  const shape = controlNameShape(name);
  if (shape) throw new FormParseError(`${at}.name "${name}": ${shape}`);
  return {
    id: objectId(raw.id, `${at}.id`),
    type,
    name,
    // A control its container lays out (a Toolbar's button) has none.
    x: raw.x === undefined ? 0 : num(raw.x, `${at}.x`),
    y: raw.y === undefined ? 0 : num(raw.y, `${at}.y`),
    width: num(raw.width, `${at}.width`),
    height: num(raw.height, `${at}.height`),
    tabIndex: typeof raw.tabIndex === "number" ? raw.tabIndex : index,
    ...(raw.locked === true ? { locked: true } : {}),
    ...(raw.hidden === true ? { hidden: true } : {}),
    ...(typeof raw.parent === "string" ? { parent: raw.parent } : {}),
    ...(typeof raw.slot === "string" ? { slot: raw.slot } : {}),
    ...parseHandlers(raw.handlers, `${at}.handlers`),
    ...parseBinds(raw.binds, `${at}.binds`),
    ...specsRecord(type, raw.specs, `${at}.specs`),
    props: builtin
      ? { ...builtin.defaultProps(name), widthSizing: "fixed", heightSizing: "fixed", ...props }
      : props,
    ...parseMobile(raw.mobile, `${at}.mobile`, colors),
    ...parseStates(raw.states, `${at}.states`),
  };
}

/** `specs:` — the control's structured design properties, each checked by
 *  the schema its type declares (a left-out one is its default). */
function specsRecord(type: string, raw: unknown, at: string): { specs?: ControlSpecs } {
  try {
    const specs = parseSpecs(type, raw, at);
    return specs ? { specs } : {};
  } catch (error) {
    throw new FormParseError(error instanceof Error ? error.message : String(error));
  }
}

/** `binds:` — a one-way formula as a string, a two-way one as a map. */
export function parseBinds(raw: unknown, what: string): { binds?: Record<string, BindSpec> } {
  if (raw === undefined) return {};
  if (!isRecord(raw)) throw new FormParseError(`${what} must be an object.`);
  const binds: Record<string, BindSpec> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string") binds[key] = { formula: value };
    else if (isRecord(value) && typeof value.formula === "string")
      binds[key] =
        value.twoWay === true
          ? { formula: value.formula, twoWay: true }
          : { formula: value.formula };
    else throw new FormParseError(`${what}.${key} must be a formula, or { formula, twoWay }.`);
  }
  return Object.keys(binds).length ? { binds } : {};
}

export function parseCommand(raw: unknown, at: string): CommandSpec {
  if (!isRecord(raw)) throw new FormParseError(`${at} must be an object.`);
  const id = objectId(raw.id, `${at}.id`);
  const parent = typeof raw.parent === "string" ? { parent: raw.parent } : {};
  const name = str(raw.name, `${at}.name`);
  const shape = controlNameShape(name);
  if (shape) throw new FormParseError(`${at}.name "${name}": ${shape}`);
  if (RESERVED_COMMAND_NAMES.has(name))
    throw new FormParseError(`${at}.name "${name}" is a word toolbars and title lists reserve.`);
  const text = (value: unknown, what: string) => (value == null ? "" : str(value, what));
  const handler = text(raw.handler, `${at}.handler`);
  if (handler && !HANDLER_RE.test(handler))
    throw new FormParseError(`${at}.handler "${handler}" is not a method name.`);
  let shortcut = text(raw.shortcut, `${at}.shortcut`) || null;
  if (shortcut) {
    try {
      // Kept in canonical order, so the panel's warnings compare it.
      shortcut = checkShortcut(shortcut);
    } catch (error) {
      throw new FormParseError(`${at}.shortcut: ${(error as Error).message}`);
    }
  }
  return {
    id,
    ...parent,
    name,
    text: text(raw.text, `${at}.text`),
    icon: text(raw.icon, `${at}.icon`) || null,
    group: text(raw.group, `${at}.group`),
    shortcut,
    toggle: raw.toggle === true,
    checked: raw.checked === true,
    enabled: raw.enabled !== false,
    visible: raw.visible !== false,
    handler: handler || null,
    tag: text(raw.tag, `${at}.tag`),
    ...commandBinds(raw.binds, `${at}.binds`),
  };
}

/** A command's `binds:`: one-way formulas for the rows COMMAND_BIND_KEYS
 *  names (a command has no cell to write back to). */
function commandBinds(raw: unknown, at: string): { binds?: Record<string, BindSpec> } {
  const found = parseBinds(raw, at);
  for (const [key, bind] of Object.entries(found.binds ?? {})) {
    if (!COMMAND_BIND_KEYS.includes(key))
      throw new FormParseError(
        `${at}.${key}: a command binds only ${COMMAND_BIND_KEYS.join(", ")}.`,
      );
    if (bind.twoWay) throw new FormParseError(`${at}.${key}: a command's row binds one way only.`);
  }
  return found;
}

export function stringList(raw: unknown, at: string): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new FormParseError(`${at} must be an array.`);
  return raw.map((entry, i) => str(entry, `${at}[${String(i)}]`));
}

export function parseToolbar(raw: unknown, at: string): FormToolbarSpec {
  if (raw === undefined || raw === null) return DEFAULT_FORM_TOOLBAR;
  if (!isRecord(raw)) throw new FormParseError(`${at} must be an object.`);
  const labels = raw.labels ?? "icons";
  if (labels !== "icons" && labels !== "icons-and-text")
    throw new FormParseError(`${at}.labels must be "icons" or "icons-and-text".`);
  return { entries: stringList(raw.entries, `${at}.entries`), labels };
}

export function parsePopup(raw: unknown, at: string): PopupSpec {
  if (!isRecord(raw)) throw new FormParseError(`${at} must be an object.`);
  const name = str(raw.name, `${at}.name`);
  const shape = controlNameShape(name);
  if (shape) throw new FormParseError(`${at}.name "${name}": ${shape}`);
  return {
    id: objectId(raw.id, `${at}.id`),
    name,
    items: stringList(raw.items, `${at}.items`),
  };
}

/** One window's fields (`window`, `controls`, `commands`, `code`, …) off one
 *  entry of a project's `windows`. `at` prefixes the error paths ("windows[1].")
 *  so a project error says which window. A missing optional field takes its
 *  blank-window default. `userControl`: it is a UserControl's surface (its
 *  size floor is USER_CONTROL_MIN, and its spec is marked). */
export function parseFormRecord(
  raw: Record<string, unknown>,
  at = "",
  { userControl = false }: { readonly userControl?: boolean } = {},
): WindowDoc {
  const min = userControl ? USER_CONTROL_MIN : FORM_MIN;
  if (!isRecord(raw.window)) throw new FormParseError(`${at}window must be an object.`);
  const blank = blankForm().form;
  const name = str(raw.window.name ?? blank.name, "window.name");
  const initialFocus =
    raw.window.initialFocus === undefined ||
    raw.window.initialFocus === null ||
    raw.window.initialFocus === ""
      ? null
      : str(raw.window.initialFocus, "window.initialFocus");
  const form: WindowSpec = {
    name,
    // A window's Text starts as its name, so a file leaves it out while it is.
    text: str(raw.window.text ?? name, "window.text"),
    width: Math.max(min.width, num(raw.window.width ?? blank.width, "window.width")),
    height: Math.max(min.height, num(raw.window.height ?? blank.height, "window.height")),
    minWidth: Math.max(0, num(raw.window.minWidth ?? 0, "window.minWidth")),
    minHeight: Math.max(0, num(raw.window.minHeight ?? 0, "window.minHeight")),
    resizable: raw.window.resizable !== false,
    titlebar: raw.window.titlebar !== false,
    closable: raw.window.closable !== false,
    minimizable: raw.window.minimizable !== false,
    maximizable: raw.window.maximizable !== false,
    utility: raw.window.utility === true,
    backColor: formBackColor(raw.window.backColor),
    locked: raw.window.locked === true,
    startPosition: isFormStartPosition(raw.window.startPosition)
      ? raw.window.startPosition
      : blank.startPosition,
    allowDrop: raw.window.allowDrop === true,
    initialFocus,
    ...parseMobile(
      raw.window.mobile,
      `${at}window.mobile`,
      new Set(["backColor"]),
      MOBILE_FORM_KEYS,
    ),
    ...parseHandlers(raw.window.handlers, `${at}window.handlers`),
    ...(userControl
      ? { userControl: true as const, ...parseSurface(raw.window, `${at}window.`) }
      : {}),
  };
  if (!CLASS_NAME_RE.test(form.name))
    throw new FormParseError(`window.name "${form.name}" is not a valid name.`);
  const rawControls = raw.controls ?? [];
  if (!Array.isArray(rawControls)) throw new FormParseError("controls must be an array.");
  const parsed = rawControls.map(parseControl);
  const ids = new Set<string>();
  for (const c of parsed) {
    if (ids.has(c.id)) throw new FormParseError(`Duplicate control id "${c.id}".`);
    ids.add(c.id);
  }
  // A parent that is not a container on this form (or makes a cycle) is
  // dropped: the control sits on the form, where its x/y put it.
  const parents = parentMap(parsed);
  const byId = new Map(parsed.map((c) => [c.id, c]));
  const controls = parsed.map((c) => {
    if (c.parent === undefined || parents.get(c.id) !== c.parent) {
      if (c.parent === undefined && c.slot === undefined) return c;
      const { parent: _dropped, slot: _slot, ...rest } = c;
      return rest;
    }
    // A slot its container does not have is its container's first; a
    // control its container lays out has no Left/Top of its own.
    const container = byId.get(c.parent);
    const placed = flowOfControl(container) ? { ...c, x: 0, y: 0 } : c;
    const slot = slotOf(container, c.slot);
    if ((c.slot ?? null) === slot) return placed;
    const { slot: _slot, ...rest } = placed;
    return slot === null ? rest : { ...rest, slot };
  });
  if (raw.menus !== undefined)
    throw new FormParseError(
      `${at}menus: is no longer a form key. A form's menu is now commands: (with toolbar:, titleCommands: and popups:).`,
    );
  const rawCommands = raw.commands ?? [];
  if (!Array.isArray(rawCommands)) throw new FormParseError(`${at}commands must be an array.`);
  const parsedCommands = rawCommands.map((m, i) => parseCommand(m, `${at}commands[${String(i)}]`));
  // A parent that is gone, or makes a cycle, is dropped: the command moves
  // to the top level (a peer deleted the submenu it was put in).
  const commandUp = commandParents(parsedCommands);
  const commands = parsedCommands.map((m) => {
    if (m.parent === undefined || commandUp.get(m.id) === m.parent) return m;
    const { parent: _dropped, ...rest } = m;
    return rest;
  });
  const rawPopups = raw.popups ?? [];
  if (!Array.isArray(rawPopups)) throw new FormParseError(`${at}popups must be an array.`);
  const popups = rawPopups.map((p, i) => parsePopup(p, `${at}popups[${String(i)}]`));
  const titleCommands = stringList(raw.titleCommands, `${at}titleCommands`);
  const toolbar = parseToolbar(raw.toolbar, `${at}toolbar`);
  for (const entry of [...commands, ...popups]) {
    if (ids.has(entry.id)) throw new FormParseError(`Duplicate id "${entry.id}".`);
    ids.add(entry.id);
  }
  // The component tray (F16 § 4): ids and names share the controls'.
  const rawTray = raw.tray ?? [];
  if (!Array.isArray(rawTray)) throw new FormParseError(`${at}tray must be an array.`);
  const tray: TrayItemSpec[] = rawTray.map((entry: unknown, i) =>
    parseTrayItem(entry, `${at}tray[${String(i)}]`),
  );
  for (const t of tray) {
    if (ids.has(t.id)) throw new FormParseError(`Duplicate id "${t.id}".`);
    ids.add(t.id);
    if (controls.some((c) => c.name === t.name) || tray.some((o) => o !== t && o.name === t.name))
      throw new FormParseError(`Two things on ${form.name} are named "${t.name}".`);
  }
  const code = raw.code === undefined ? defaultCode(form.name) : str(raw.code, "code");
  return {
    form,
    controls,
    ...(tray.length ? { tray } : {}),
    commands,
    titleCommands,
    toolbar,
    popups,
    code,
  };
}

export type { WindowDoc } from "./form-model.ts";
export { CLASS_NAME_RE, FormParseError } from "./names.ts";
