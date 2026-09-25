// A running control's host side, assembled from its class descriptor — the
// one implementation of every control member the generated Wren calls
// (`button.text=`, `control.move`, `listbox.listOp_`), for runtime.ts and
// test-run.ts alike. Pure: DOM-free and VM-free.
//
// Each host prop of the class and its ancestors is answered, in order, by:
//   1. the control's own members (a list's selection, a FileList's files);
//   2. the shared groups' implementations below — Control's geometry and
//      Visible, the Box props' Enabled and AllowDrop, VisualControl's Font
//      and TabIndex — which need the running form (`ControlBacking`);
//   3. its stored value, coerced by its type (a colour's theme null, `#ABC`
//      lower-cased), with its design metadata's rule applied (an exclusive
//      boolean clears the others).
// Methods come from the control's own members, else Control's. A member
// nothing answers is a descriptor/build mismatch and throws when the host is
// assembled, not when a program first calls it.

import {
  instanceOf,
  lineage,
  type ClassDesc,
  type Instance,
  type MethodDesc,
  type MethodsImpl,
  type PropDesc,
  type PropsImpl,
} from "../bindings/define.ts";
import { COLOR_TEXT_HINT, colorFields, colorText } from "./controls/appearance.ts";
import { FONT_KEYS, type AnyControlInstance, type PropValue } from "./controls/types.ts";
import type { Rect } from "./form-model.ts";
import { BOX_PROPS, Control, VisualControl } from "./model/control.ts";
import { printerFontOf } from "./print-model.ts";

/** What a running control needs from the form it is on (or from the
 *  test host standing in for one). */
export interface ControlBacking {
  /** How an error names the control (`text1`, or `TextBox` for one code made). */
  name(): string;
  rect(): Rect;
  setRect(rect: Rect): void;
  visible(): boolean;
  setVisible(visible: boolean): void;
  /** Enabled changed (the instance already has it): a container's contents
   *  follow, and a control losing it loses the focus. */
  setEnabled(enabled: boolean): void;
  setFileDrop(on: boolean): void;
  tabIndex(): number;
  /** `setFocus()`: throws its own message when the control cannot take it. */
  focus(): void;
  setZ(position: 0 | 1): void;
  /** Set true an exclusive boolean: the others of the type let go, form-wide
   *  or in this control's container. */
  clearOthers(key: string, scope: true | "container"): void;
  /** A stored value changed from code (a Row's or Column's flow follows). */
  changed(): void;
  /** WidthSizing or HeightSizing changed from code: the control's host
   *  re-sizes (Fill and Hug take over from its Width/Height, or give back). */
  sizingChanged(): void;
}

type ErasedProp = { get(): unknown; set?(value: unknown): unknown };
type ErasedMethod = (args: Record<string, unknown>) => unknown;

/** A control's Font as the Font value's map. */
function fontOf(i: AnyControlInstance) {
  const read = (key: (typeof FONT_KEYS)[number]) => i.get(key);
  return {
    name: String(read("fontName") ?? ""),
    size: Number(read("fontSize") ?? 14),
    bold: read("fontBold") === true,
    italic: read("fontItalic") === true,
    underline: read("fontUnderline") === true,
  };
}

/** Control's own props and methods. */
function controlMembers(
  i: AnyControlInstance,
  b: ControlBacking,
): {
  props: Omit<PropsImpl<(typeof Control)["props"]>, "group">;
  methods: MethodsImpl<(typeof Control)["methods"]>;
} {
  const geometry = (edit: (r: Rect, n: number) => Rect) => ({
    get: () => b.rect(),
    set: (value: number) => b.setRect(edit(b.rect(), Math.round(value))),
  });
  const left = geometry((r, n) => ({ ...r, x: n }));
  const top = geometry((r, n) => ({ ...r, y: n }));
  const width = geometry((r, n) => ({ ...r, width: Math.max(1, n) }));
  const height = geometry((r, n) => ({ ...r, height: Math.max(1, n) }));
  return {
    props: {
      left: { get: () => left.get().x, set: left.set },
      top: { get: () => top.get().y, set: top.set },
      width: { get: () => width.get().width, set: width.set },
      height: { get: () => height.get().height, set: height.set },
      visible: {
        get: () => b.visible(),
        set: (value) => {
          i.set("visible", value);
          b.setVisible(value);
        },
      },
      tagText_: { get: () => String(i.get("tag") ?? "") },
      widthSizing: sizingProp("widthSizing", i, b),
      heightSizing: sizingProp("heightSizing", i, b),
    },
    methods: {
      setFocus: () => b.focus(),
      move: ({ left: x, top: y, width: w, height: h }) => {
        const r = b.rect();
        b.setRect({
          x: Math.round(x),
          y: Math.round(y),
          width: Math.max(1, Math.round(w ?? r.width)),
          height: Math.max(1, Math.round(h ?? r.height)),
        });
      },
      bringToFront: () => b.setZ(0),
      sendToBack: () => b.setZ(1),
    },
  };
}

/** WidthSizing / HeightSizing: stored, and the host re-sized. */
function sizingProp(key: "widthSizing" | "heightSizing", i: AnyControlInstance, b: ControlBacking) {
  return {
    get: (): "fixed" | "hug" | "fill" => {
      const value = i.get(key);
      return value === "hug" || value === "fill" ? value : "fixed";
    },
    set: (value: "fixed" | "hug" | "fill") => {
      i.set(key, value);
      b.sizingChanged();
    },
  };
}

/** The Box props' and VisualControl's members that need the form. */
function sharedProps(
  i: AnyControlInstance,
  b: ControlBacking,
): Pick<PropsImpl<typeof BOX_PROPS>, "enabled" | "allowDrop"> &
  Pick<PropsImpl<(typeof VisualControl)["props"]>, "tabIndex" | "font"> {
  return {
    enabled: {
      get: () => i.get("enabled") !== false,
      set: (value) => {
        i.set("enabled", value);
        b.setEnabled(value);
      },
    },
    allowDrop: {
      get: () => i.get("allowDrop") === true,
      set: (value) => {
        i.set("allowDrop", value);
        b.setFileDrop(value);
      },
    },
    // The Tab order is the designer's; code setting it is kept (and read
    // back), not applied.
    tabIndex: {
      get: () => {
        const set = i.get("tabIndex");
        return typeof set === "number" ? set : b.tabIndex();
      },
      set: (value) => i.set("tabIndex", value),
    },
    font: {
      get: () => fontOf(i),
      set: (value) => {
        const font = printerFontOf(value, `${b.name()}.font`);
        for (const k of FONT_KEYS) i.set(k, font[k]);
      },
    },
  };
}

/** A stored value's prop: read as stored, written coerced by its type. */
function storedProp(
  key: string,
  p: PropDesc,
  i: AnyControlInstance,
  b: ControlBacking,
): ErasedProp {
  // A colour is stored as its text and crosses as the Color value.
  const isColor = p.type.type === "value" && p.type.cls?.name === "Color";
  return {
    get: () => (isColor ? colorFields(i.get(key)) : i.get(key)),
    set: (raw: unknown) => {
      let value = raw as PropValue;
      if (isColor) {
        if (value === null || value === "") value = null;
        else {
          const text = colorText(value);
          if (text === null) throw new Error(`${b.name()}.${key} must be ${COLOR_TEXT_HINT}.`);
          value = text;
        }
      }
      i.set(key, value);
      const scope = p.design?.exclusive;
      if (scope && value === true) b.clearOthers(key, scope);
      b.changed();
    },
  };
}

/** Every prop and method a class and its ancestors declare. */
function members(desc: ClassDesc) {
  const props = new Map<string, PropDesc>();
  const methods = new Map<string, MethodDesc>();
  for (const c of lineage(desc)) {
    for (const [k, p] of Object.entries(c.props)) props.set(k, p);
    for (const [k, m] of Object.entries(c.methods)) methods.set(k, m);
  }
  return { props, methods };
}

/** The host instance of one running control. */
export function controlHost(
  desc: ClassDesc,
  i: AnyControlInstance,
  b: ControlBacking,
): Instance<ClassDesc> {
  const base = controlMembers(i, b);
  const shared: Record<string, ErasedProp> = { ...base.props, ...sharedProps(i, b) } as never;
  const own = (i.members?.props ?? {}) as Record<string, ErasedProp | undefined>;
  const ownMethods = (i.members?.methods ?? {}) as Record<string, ErasedMethod | undefined>;
  const baseMethods = base.methods as unknown as Record<string, ErasedMethod>;
  const all = members(desc);
  const props: Record<string, ErasedProp> = {};
  for (const [key, p] of all.props) {
    if (p.where !== "host") continue;
    const impl = own[key] ?? shared[key] ?? (p.design ? storedProp(key, p, i, b) : undefined);
    if (!impl) throw new Error(`${desc.name}.${key}: the control answers no such property.`);
    props[key] = impl;
  }
  const methods: Record<string, ErasedMethod> = {};
  for (const [name, m] of all.methods) {
    if (m.where !== "host") continue;
    const fn = ownMethods[name] ?? baseMethods[name];
    if (!fn) throw new Error(`${desc.name}.${name}: the control answers no such method.`);
    methods[name] = fn;
  }
  // Assembled per key from the descriptor itself, so the compiler cannot
  // line the members up; each part above is typed against its descriptor.
  return instanceOf(desc, { props, methods });
}
