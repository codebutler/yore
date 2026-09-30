// A UserControl as a control type (F15): what a form placing one sees of it.
// In the designer it is its surface's image (print-view.ts surfaceImage: its
// controls in design mode, no code run). At run time the runtime embeds it:
// the build calls the run's `embed`, which makes the instance's run form —
// its own controls, its own class instance — and hands back its surface.

import type { Widget } from "../../../gui/toolkit.ts";
import type { FormDoc } from "../form-model.ts";
import { surfaceImage } from "../print-view.ts";
import {
  builtinControlType,
  type AnyControlInstance,
  type BuildContext,
  type ControlRegistry,
  type ControlType,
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

/** The rows a placed UserControl has before it exposes any of its own
 *  (F15.3): where it is, its size and its Tab place — what the form, not the
 *  UserControl, decides. */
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

/** An instance whose widget is `widget` and whose values are its stored
 *  ones (a UserControl exposes none of its own yet: F15.3). */
export function surfaceInstance(
  widget: Widget,
  props: Readonly<Record<string, PropValue>>,
  dispose: () => void,
): AnyControlInstance {
  const values: Record<string, PropValue> = { ...props };
  return {
    widget,
    set(prop, value) {
      values[prop] = value;
    },
    get: (prop) => values[prop] ?? null,
    on() {},
    focus() {},
    focusTarget: () => widget,
    press() {},
    dispose,
  };
}

/** The control type of `unit`: its class name, its surface's size, the
 *  design image; `embed` builds it at run time (null: the designer's
 *  registry, which never runs one). `types` is the registry it is in (a
 *  UserControl may place another). */
export function userControlType(
  unit: UserControlUnit,
  types: () => ControlRegistry,
  embed: EmbedUserControl | null,
): ControlType {
  const box = builtinControlType("Box")!;
  const name = unit.doc.form.name;
  const size = { width: unit.doc.form.width, height: unit.doc.form.height };
  let building = false;
  return {
    ...box,
    type: name,
    label: name,
    icon: "package",
    namePrefix: name,
    defaultSize: size,
    minSize: { width: 16, height: 16 },
    props: box.props.filter((p) => PLACEMENT.has(p.key)),
    events: [],
    container: false,
    defaultProps: (controlName) =>
      Object.fromEntries(
        Object.entries(box.defaultProps(controlName)).filter(([k]) => PLACEMENT.has(k)),
      ),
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
        const image = surfaceImage(types(), unit.doc);
        return surfaceInstance(image, props, () => image.dispose());
      } finally {
        building = false;
      }
    },
    adopt() {
      throw new Error(`A ${name} is placed in the designer; code cannot make one yet.`);
    },
    sampleOf: () => null,
  };
}
