// A UserControl as a control type (F15): what a form placing one sees of it.
// In the designer it is its surface's image (print-view.ts surfaceImageParts:
// its controls in design mode, no code run). At run time the runtime embeds
// it: the build calls the run's `embed`, which makes the instance's run form —
// its own controls, its own class instance — and hands back its surface.
//
// What it exposes (F15.3): its placement rows, its FORWARDED properties (a
// name for one of its controls' properties, previewed on the design image),
// its CODE properties (a public getter/setter pair whose setter's parameter is
// annotated — applied at run, never previewed: no code runs in the designer)
// and the events it RAISES, each delivered as a `<Name><Event>Event`.

import { Box, type Widget } from "../../../gui/toolkit.ts";
import type { JsonValue } from "../../../std/json-value.ts";
import {
  userControlIcon,
  type ExposedProp,
  type FormDoc,
  type RaisedEvent,
} from "../form-model.ts";
import { surfaceImageParts } from "../print-view.ts";
import { paintControlPreview } from "../control-preview.ts";
import { codeProperties } from "./code-properties.ts";
import { stateStyles } from "./state-styles.ts";
import {
  builtinControlType,
  effectiveDefaults,
  type AnyControlInstance,
  type BuildContext,
  type ControlRegistry,
  type ControlType,
  type EventSpec,
  type PropSpec,
  type PropValue,
} from "./registry.ts";

/** A project's UserControl: its id and its surface's document. */
export interface UserControlUnit {
  readonly id: string;
  readonly doc: FormDoc;
}

/** How a run embeds a placed UserControl: its surface, built and wired. */
export type EmbedUserControl = (
  unit: UserControlUnit,
  props: Readonly<Record<string, PropValue>>,
  context: BuildContext,
) => AnyControlInstance;

/** The rows a placed UserControl has whatever it exposes: where it is, its
 *  size and its Tab place — what the form, not the UserControl, decides. */
const PLACEMENT = new Set([
  "name",
  "tag",
  "left",
  "top",
  "width",
  "height",
  "widthSizing",
  "heightSizing",
  "colSpan",
  "tabIndex",
  "visible",
  "enabled",
]);

/** What a placed UserControl's surface itself takes, the form's say over it
 *  at run time as on any control: shown or not, enabled or not, and the
 *  value kept with it (Tag). */
export const SURFACE_PROPS: ReadonlySet<string> = new Set(["visible", "enabled", "tag"]);

export { PLACED_MEMBERS } from "../prelude.ts";

/** A placed member of the control `placed` places a UserControl with: its
 *  value, after setting it when `value` is given. Visible, Enabled and Tag
 *  are its surface's; Width and Height its size on the form. */
export function placedMember(
  placed: AnyControlInstance,
  name: string,
  value?: JsonValue,
): JsonValue {
  const widget = placed.widget;
  if (name === "width" || name === "height") {
    if (value !== undefined) {
      if (typeof value !== "number" || !(value >= 1))
        throw new Error(`${name} must be a number of pixels, 1 or more.`);
      if (name === "width") widget.width(value);
      else widget.height(value);
    }
    return name === "width" ? widget.getWidth() : widget.getHeight();
  }
  if (name === "tag") {
    if (value !== undefined) widget.tag(value);
    return widget.getTag();
  }
  if (value !== undefined) placed.set(name, value as PropValue);
  return placed.get(name) as JsonValue;
}

/** A running placed UserControl: its surface, whose Visible and Enabled are
 *  the Box's it is (and follow the form's stored values); `slot` gives the
 *  container of each of its slots (F15.6). */
export function placedSurface(
  widget: Widget,
  props: Readonly<Record<string, PropValue>>,
  dispose: () => void,
  slot?: (name: string) => Widget | null,
): AnyControlInstance {
  const inner = builtinControlType("Box")!.adopt(widget);
  for (const prop of SURFACE_PROPS)
    if (props[prop] !== undefined && props[prop] !== null) inner.set(prop, props[prop]!);
  return surfaceInstance(
    widget,
    props,
    dispose,
    (prop, value) => {
      if (SURFACE_PROPS.has(prop)) inner.set(prop, value);
    },
    slot,
  );
}

/** The id of the UserControl's own container its slot `name` is, or null. */
export function slotControl(doc: FormDoc, name: string): string | null {
  return (doc.form.slots ?? []).find((x) => x.name === name)?.control ?? null;
}

/** The class a UserControl event's `e` is: `RatingChangedEvent`. */
export function userControlEventClass(unit: string, event: string): string {
  return `${unit}${event}Event`;
}

/** A forwarded property's control and that control's row for the property,
 *  or null when either is gone (the designer marks it). */
export function forwardedTarget(
  types: ControlRegistry,
  doc: FormDoc,
  exposed: ExposedProp,
): { control: FormDoc["controls"][number]; spec: PropSpec } | null {
  const control = doc.controls.find((c) => c.id === exposed.control);
  if (!control || !types.has(control.type)) return null;
  const spec = types.type(control.type).props.find((p) => p.key === exposed.prop);
  return spec ? { control, spec } : null;
}

/** The Events rows of what a UserControl raises. */
function raisedEvents(unit: string, raises: readonly RaisedEvent[]): EventSpec[] {
  return raises.map((e) => ({
    name: e.name,
    params: ["e"],
    description: `${unit} raised ${e.name}${
      e.params.length ? ` (e.${e.params.map((p) => p.name).join(", e.")})` : ""
    }. e.source is the ${unit}.`,
  }));
}

/** An instance whose widget is `widget` and whose values are its stored
 *  ones; `forward` passes a value on to what it previews. */
export function surfaceInstance(
  widget: Widget,
  props: Readonly<Record<string, PropValue>>,
  dispose: () => void,
  forward: (prop: string, value: PropValue) => void = () => {},
  slot?: (name: string) => Widget | null,
): AnyControlInstance {
  const values: Record<string, PropValue> = { ...props };
  // Its Box is the control's whole surface: looks go on it like any widget's.
  const states = stateStyles(widget, String(props.name ?? "?"));
  return {
    widget,
    setStates: states.set,
    previewState: states.preview,
    ...(slot ? { slot } : {}),
    set(prop, value) {
      values[prop] = value;
      forward(prop, value);
    },
    get: (prop) => values[prop] ?? null,
    on() {},
    focus() {},
    focusTarget: () => widget,
    press() {},
    dispose,
  };
}

/** A stored value as a UserControl's run class takes it (F15.3): a colour
 *  or font tagged with its class (the prelude parses it back), anything else
 *  as it is. */
export function tagValue(kind: string, value: PropValue): JsonValue {
  if ((kind === "color" || kind === "font") && typeof value === "string" && value !== "")
    return { kind_: kind === "color" ? "Color" : "Font", text: value };
  return value as JsonValue;
}

/** The stored values of a placed UserControl's code properties, tagged. */
export function codeValues(
  doc: FormDoc,
  props: Readonly<Record<string, PropValue>>,
): Record<string, JsonValue> {
  return Object.fromEntries(
    codeProperties(doc)
      .rows.filter((r) => props[r.key] !== undefined)
      .map((r) => [r.key, tagValue(r.kind, props[r.key]!)]),
  );
}

/** The keys of a placed UserControl's props its instance takes at run time:
 *  its forwarded and code properties (not its placement). */
export function exposedKeys(types: ControlRegistry, doc: FormDoc): Set<string> {
  return new Set([
    ...(doc.form.exposed ?? []).filter((e) => forwardedTarget(types, doc, e)).map((e) => e.name),
    ...codeProperties(doc).rows.map((r) => r.key),
  ]);
}

/** The control type of `unit`: its class name, its surface's size, the
 *  design image; `embed` builds it at run time (null: the designer's
 *  registry, which never runs one). `types` is the registry it is in (a
 *  UserControl may place another, and its forwarded rows are its controls'). */
export function userControlType(
  unit: UserControlUnit,
  types: () => ControlRegistry,
  embed: EmbedUserControl | null,
): ControlType {
  // Not Box's `propDefaults`: it answers for Box's rows, and a placed
  // UserControl's defaults are its own `defaultProps`.
  const { propDefaults: _boxDefaults, ...box } = builtinControlType("Box")!;
  const doc = unit.doc;
  const name = doc.form.name;
  const size = { width: doc.form.width, height: doc.form.height };
  const exposed = doc.form.exposed ?? [];
  let building = false;
  // Rows read the registry, which is still being built when this is made.
  let rows: readonly PropSpec[] | null = null;
  const props = (): readonly PropSpec[] =>
    (rows ??= [
      ...box.props.filter((p) => PLACEMENT.has(p.key)),
      ...exposed.flatMap((e): PropSpec[] => {
        const target = forwardedTarget(types(), doc, e);
        if (!target) return [];
        return [
          {
            ...target.spec,
            key: e.name,
            label: e.name,
            description: `${target.spec.description} (${name}'s ${target.control.name}.${target.spec.label}.)`,
          },
        ];
      }),
      ...codeProperties(doc).rows,
    ]);
  const forwarded = (prop: string) => exposed.find((e) => e.name === prop);
  return {
    ...box,
    type: name,
    label: name,
    icon: userControlIcon(doc.form),
    namePrefix: name,
    defaultSize: size,
    minSize: { width: 16, height: 16 },
    get props() {
      return props();
    },
    events: raisedEvents(name, doc.form.raises ?? []),
    // With slots it holds the controls a form places in them (F15.6).
    container: (doc.form.slots ?? []).length > 0,
    ...((doc.form.slots ?? []).length
      ? { slots: doc.form.slots!.map((x) => ({ name: x.name, label: x.name })) }
      : {}),
    exactSample: true,
    defaultProps: (controlName) => {
      const out: Record<string, PropValue> = Object.fromEntries(
        Object.entries(box.defaultProps(controlName)).filter(([k]) => PLACEMENT.has(k)),
      );
      // A forwarded property starts as its control has it.
      for (const e of exposed) {
        const target = forwardedTarget(types(), doc, e);
        if (target)
          out[e.name] =
            target.control.props[e.prop] ??
            effectiveDefaults(
              types().type(target.control.type),
              target.control.props,
              target.control.name,
            )[e.prop] ??
            null;
      }
      return out;
    },
    build(mode, props, context = {}) {
      if (mode === "run") {
        if (!embed) throw new Error(`${name} runs only in a program.`);
        return embed(unit, props, context);
      }
      // One placed inside itself (directly or through another) would never
      // end: it draws as its type's name instead.
      if (building) return box.build("design", {}, context);
      building = true;
      try {
        const { box: image, instances } = surfaceImageParts(types(), doc);
        image.widthSizing("fill").heightSizing("fill");
        const preview = (prop: string, value: PropValue) => {
          const e = forwarded(prop);
          if (e) instances.get(e.control)?.set(e.prop, value);
        };
        for (const [prop, value] of Object.entries(props)) preview(prop, value);
        // A slot is a layer over its container in the image, where the
        // designer draws the form's controls placed in it (F15.6). A layer
        // of its own, not the container: the designer keeps a slot's own
        // children, and a Frame's title is its own, not its content.
        const layers = new Map<string, Widget>();
        const slot = (slotName: string) => {
          const id = slotControl(doc, slotName);
          const container = id === null ? undefined : instances.get(id)?.widget;
          if (!container) return null;
          let layer = layers.get(slotName);
          if (!layer) {
            layer = new Box().absolute().inset(0);
            container.append(layer);
            layers.set(slotName, layer);
          }
          return layer;
        };
        return {
          ...surfaceInstance(image, props, () => image.dispose(), preview, slot),
          preview: (project, onError) =>
            paintControlPreview(project, unit, props, instances, image, onError),
        };
      } finally {
        building = false;
      }
    },
    adopt() {
      throw new Error(`A ${name} is placed in the designer; code cannot make one yet.`);
    },
    sampleOf: (event) =>
      (doc.form.raises ?? []).some((e) => e.name === event)
        ? userControlEventClass(name, event)
        : null,
  };
}
