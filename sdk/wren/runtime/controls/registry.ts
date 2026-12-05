import { BUILTIN_DESIGNS, CONTAINER_DESIGN, OTHER_SHAPE } from "./catalog.ts";
export { controlShape, type ControlShape } from "./catalog.ts";
// Control registry — every control the Toolbox offers, as a generic control
// type over a toolkit widget's generated designer metadata
// (widget-control.ts). Nothing else in the app switches on control type.
// `build(mode)` returns the SAME toolkit widget in design and in run (WYSIWYG
// by construction): design mode places it under DesignSurface's capture
// layer, run mode places it in a plain window and wires events.

import { Text, warningColor } from "../../../gui/toolkit.ts";
import { Command } from "../../generated/gui/commands/Command.ts";
import { Menu } from "../../generated/gui/toolkit/Menu.ts";
import type { ControlType } from "./types.ts";
import type { DesignerControl } from "../../bindings/designer.ts";
import {
  generatedBindingsSource,
  type GeneratedBindingsSource,
} from "../../generated-bindings-source.ts";
import { widgetControlType } from "./widget-control.ts";
import { defined } from "../../invariants.ts";

export { effectiveDefaults } from "./types.ts";
export type {
  AnyControlInstance,
  BuildContext,
  ControlMode,
  ControlType,
  EventSpec,
  PropSpec,
  PropValue,
} from "./types.ts";

/** What a popup is (a toolkit Menu): its hover text. */
export const MENU_DESCRIPTION = Menu.description;

/** What a command is (a form's commands are toolkit Commands): its hover text. */
export const COMMAND_DESCRIPTION = Command.description;

/** Each built-in control's type, made the first time it is asked for, per
 *  bindings source: a type needs its widget's generated class, which the
 *  realm's source serves (a packaged program's carries only the modules its
 *  forms use, so its other controls are never made). */
const builtBySource = new WeakMap<GeneratedBindingsSource, Map<string, ControlType>>();

function builtType(design: DesignerControl): ControlType {
  const source = generatedBindingsSource();
  let built = builtBySource.get(source);
  if (!built) {
    built = new Map();
    builtBySource.set(source, built);
  }
  let type = built.get(design.widget);
  if (!type) {
    type = widgetControlType(design);
    built.set(design.widget, type);
  }
  return type;
}

/** The controls offered for new placement in Wrench, in Toolbox order. */
export function controlTypes(): readonly ControlType[] {
  return BUILTIN_DESIGNS.filter((design) => design.toolbox !== "hidden").map(builtType);
}

/** A Toolbox control, or null for any other type name. */
export function builtinControlType(type: string): ControlType | null {
  const design = BUILTIN_DESIGNS.find((d) => d.widget === type);
  return design ? builtType(design) : null;
}

/** The plain container's control type (`@wren-role container`). */
export function containerControlType(): ControlType {
  return defined(
    builtinControlType(CONTAINER_DESIGN.widget),
    "required builtinControlType(CONTAINER_DESIGN.widget)",
  );
}

/**
 * The control types one project can use (F15.1): the Toolbox's, then the
 * project's own and its libraries' (F15.2 on). Everything that builds a
 * control, lists its Properties and Events rows, or offers it in the Toolbox
 * asks the project's registry, never a global list. A type it does not know
 * is a placeholder: a labelled box in the designer, and an error when the
 * program runs — a file naming it still opens (a library that has not
 * resolved yet, one that is gone).
 */
export class ControlRegistry {
  readonly #extra: readonly ControlType[];

  constructor(extra: readonly ControlType[] = []) {
    this.#extra = extra;
  }

  /** Every type the Toolbox offers, in its order. */
  all(): readonly ControlType[] {
    return [...controlTypes(), ...this.#extra];
  }

  /** Whether the project can use `type`. */
  has(type: string): boolean {
    return !!builtinControlType(type) || this.#extra.some((k) => k.type === type);
  }

  /** The type named `type`, or its placeholder. */
  type(type: string): ControlType {
    return (
      builtinControlType(type) ?? this.#extra.find((k) => k.type === type) ?? placeholderType(type)
    );
  }

  /** A Toolbox type by name, any case (a verb's argument). */
  find(name: string): ControlType | null {
    return this.all().find((k) => k.type.toLowerCase() === name.toLowerCase()) ?? null;
  }
}

/** The Toolbox's controls alone: a project with no UserControls and no
 *  libraries, and tests. */
export const BUILTIN_CONTROLS = new ControlRegistry();

const placeholders = new Map<string, ControlType>();

/** A type no one provides: a labelled box in the designer, an error at run
 *  time. It keeps the control's stored values as they are. */
function placeholderType(type: string): ControlType {
  let found = placeholders.get(type);
  if (found) return found;
  const box = containerControlType();
  const missing = () =>
    new Error(`${type} is not a control this project has: no UserControl or library provides it.`);
  found = {
    ...box,
    type,
    label: type,
    namePrefix: type,
    defaultSize: OTHER_SHAPE.defaultSize,
    minSize: OTHER_SHAPE.minSize,
    props: [],
    events: [],
    container: false,
    defaultProps: () => ({}),
    build(mode, props, context) {
      if (mode === "run") throw missing();
      const instance = box.build("design", {}, context);
      void props;
      instance.widget
        .border(warningColor(0.8))
        .background(warningColor(0.08))
        .foreground(warningColor())
        .child(new Text(`${type} (not available)`).size(12).p(4));
      return instance;
    },
    adopt() {
      throw missing();
    },
    sampleOf: () => null,
  };
  placeholders.set(type, found);
  return found;
}
