import { defined } from "../../invariants.ts";
// Control registry — every control the Toolbox offers, as a generic control
// type over a toolkit widget's generated designer metadata
// (widget-control.ts). Nothing else in the app switches on control type.
// `build(mode)` returns the SAME toolkit widget in design and in run (WYSIWYG
// by construction): design mode places it under DesignSurface's capture
// layer, run mode places it in a plain window and wires events.

import { DESIGNER_CONTROLS } from "../../generated/designer/index.ts";
import { Command } from "../../generated/gui/commands/Command.ts";
import { Menu } from "../../generated/gui/toolkit/Menu.ts";
import type { ControlSlot, ControlType } from "./types.ts";
import { warningColor, Text } from "../../../gui/toolkit.ts";
import { widgetControlType } from "./widget-control.ts";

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

/** Toolbox order for the classic controls: pictures and text first, then
 *  the buttons, the lists, the ranges, the files, the shapes and the layout
 *  boxes. */
const TOOLBOX_ORDER = [
  "Canvas",
  "Text",
  "Input",
  "TextArea",
  "Frame",
  "Button",
  "Checkbox",
  "Radio",
  "Select",
  "ListView",
  "Slider",
  "Image",
  "Progress",
  "FolderList",
  "FileList",
  "Shape",
  "Box",
];

/** All built-in controls, including ones hidden from the Toolbox. Existing
 *  forms and Wren code can still resolve hidden types. */
const BUILTIN_TYPES: readonly ControlType[] = [
  ...TOOLBOX_ORDER.map((name) => {
    const design = DESIGNER_CONTROLS.find((c) => c.widget === name);
    if (!design) throw new Error(`Wrench: ${name} has no designer metadata (@wren-control).`);
    return design;
  }),
  ...DESIGNER_CONTROLS.filter((c) => !c.tray && !TOOLBOX_ORDER.includes(c.widget)).sort(
    (a, b) => a.category.localeCompare(b.category) || a.widget.localeCompare(b.widget),
  ),
].map(widgetControlType);

/** The controls offered for new placement in Wrench. */
export const CONTROL_TYPES: readonly ControlType[] = BUILTIN_TYPES.filter((type) => {
  const design = DESIGNER_CONTROLS.find((control) => control.widget === type.type);
  return design?.toolbox !== "hidden";
});

/** A Toolbox control (a toolkit widget), or null for any other type name. */
export function builtinControlType(type: string): ControlType | null {
  return BUILTIN_TYPES.find((k) => k.type === type) ?? null;
}

/** What the form model needs to know about a control of `type` without the
 *  project around it: its name stem, sizes and whether it holds others. A
 *  Toolbox control's come from its type; any other type (a UserControl,
 *  F15, or one no library provides) is a plain box the form cannot see
 *  into (`open`): the controls placed in it keep the parent and slot they
 *  store, and the project's registry decides placement (F15.6). */
export interface ControlShape {
  readonly label: string;
  readonly namePrefix: string;
  readonly defaultSize: { readonly width: number; readonly height: number };
  readonly minSize: { readonly width: number; readonly height: number };
  readonly container: boolean;
  readonly flow?: "row" | "column";
  /** It lays its flowed children out itself (a Toolbar). */
  readonly ownFlow?: boolean;
  /** Its named child containers, in order (none: it is the one container). */
  readonly slots: readonly ControlSlot[];
  /** One slot per value of this list property (a TabbedPane's tabs). */
  readonly slotList?: string;
  /** Its controls are a row template (a Repeater, F16 § 6). */
  readonly repeats?: true;
  /** A type only the project knows (a UserControl, F15.6): whether it holds
   *  others, and in which slots, is its registry's to say, so the form keeps
   *  the parent and slot its controls store. */
  readonly open?: true;
}

const OTHER_SHAPE = {
  defaultSize: { width: 120, height: 60 },
  minSize: { width: 16, height: 16 },
  container: false,
  slots: [],
  open: true,
} as const;

export function controlShape(type: string): ControlShape {
  const builtin = builtinControlType(type);
  if (!builtin) return { label: type, namePrefix: type, ...OTHER_SHAPE };
  return {
    label: builtin.label,
    namePrefix: builtin.namePrefix,
    defaultSize: builtin.defaultSize,
    minSize: builtin.minSize,
    container: builtin.container === true,
    ...(builtin.flow ? { flow: builtin.flow } : {}),
    ...(builtin.ownFlow ? { ownFlow: true } : {}),
    slots: builtin.slots ?? [],
    ...(builtin.slotList ? { slotList: builtin.slotList } : {}),
    ...(builtin.repeats ? { repeats: true } : {}),
  };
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
    return [...CONTROL_TYPES, ...this.#extra];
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
  const box = defined(builtinControlType("Box"), 'builtinControlType("Box") must exist');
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
