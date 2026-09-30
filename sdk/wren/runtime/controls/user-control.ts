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

import type { Widget } from "../../../gui/toolkit.ts";
import { findClass, outline } from "../code-model.ts";
import type { ExposedProp, FormDoc, RaisedEvent } from "../form-model.ts";
import { surfaceImageParts } from "../print-view.ts";
import {
  builtinControlType,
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
  "left",
  "top",
  "width",
  "height",
  "widthSizing",
  "heightSizing",
  "tabIndex",
]);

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

/** A code property's row for its setter's annotation, or null when the
 *  annotation is not one a Properties row can edit. */
function rowForType(type: string): object | null {
  const t = type.trim();
  if (t === "String") return { kind: "text" };
  if (t === "Num") return { kind: "number" };
  if (t === "Bool") return { kind: "boolean" };
  if (t === "Color") return { kind: "color", theme: true };
  if (t === "Font") return { kind: "font" };
  const literals = t.split(/\s+or\s+/).map((part) => /^"([^"\\]*)"$/.exec(part)?.[1]);
  if (literals.length > 1 && literals.every((l) => l !== undefined))
    return {
      kind: "enum",
      options: literals.map((l) => ({ value: l!, label: l! })),
    };
  return null;
}

/** The UserControl's code properties (F15.3): a public getter with a setter
 *  of the same name whose parameter is annotated with a type a row edits.
 *  `unannotated` lists the pairs with no usable annotation (a hint). */
export function codeProperties(doc: FormDoc): {
  readonly rows: readonly PropSpec[];
  readonly unannotated: readonly string[];
} {
  const cls = findClass(outline(doc.code), doc.form.name);
  const rows: PropSpec[] = [];
  const unannotated: string[] = [];
  for (const m of cls?.members ?? []) {
    if (m.kind !== "setter" || m.isStatic) continue;
    const name = m.name.replace(/=$/, "");
    if (name.endsWith("_")) continue;
    if (!cls!.members.some((g) => g.kind === "getter" && !g.isStatic && g.name === name)) continue;
    const annotation = m.parameters[0]?.type?.text;
    const row = annotation ? rowForType(annotation) : null;
    if (!row) {
      unannotated.push(name);
      continue;
    }
    rows.push({
      ...row,
      key: name,
      label: name,
      description: `${doc.form.name}'s ${name} (set in its code). Applied when the program runs; the designer does not run code, so it does not preview it.`,
    } as PropSpec);
  }
  return { rows, unannotated };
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
): AnyControlInstance {
  const values: Record<string, PropValue> = { ...props };
  return {
    widget,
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
  const box = builtinControlType("Box")!;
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
    icon: "package",
    namePrefix: name,
    defaultSize: size,
    minSize: { width: 16, height: 16 },
    get props() {
      return props();
    },
    events: raisedEvents(name, doc.form.raises ?? []),
    container: false,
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
            types().type(target.control.type).defaultProps(target.control.name)[e.prop] ??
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
        const preview = (prop: string, value: PropValue) => {
          const e = forwarded(prop);
          if (e) instances.get(e.control)?.set(e.prop, value);
        };
        for (const [prop, value] of Object.entries(props)) preview(prop, value);
        return surfaceInstance(image, props, () => image.dispose(), preview);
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
