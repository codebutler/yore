// Data-only control catalog shared by the project reader and live registry.
import { DESIGNER_CONTROLS } from "../../generated/designer/index.ts";
import { controlMetadata, type ControlMetadata } from "./metadata.ts";
import type { ControlSlot } from "./types.ts";
import type { DesignerControl, DesignFlowRows } from "../../bindings/designer.ts";

/** The one control a designer makes when it needs a plain container (a
 *  slot's box, a stand-in for a control no one provides, Wrap in Box, a
 *  UserControl's surface): the one that declares `@wren-role container`. */
export function containerDesign(
  designs: readonly DesignerControl[] = DESIGNER_CONTROLS,
): DesignerControl {
  const found = designs.find((d) => d.role === "container");
  if (!found) throw new Error("Wrench: no control declares @wren-role container.");
  return found;
}

/** The plain container's designer metadata. */
export const CONTAINER_DESIGN = containerDesign();

/** Controls in Toolbox order: those with a declared place (`@wren-control
 *  order=<n>`) first, by it, then the rest by group and name. */
export function toolboxDesigns(designs: readonly DesignerControl[]): DesignerControl[] {
  return [...designs].sort((a, b) =>
    a.order !== undefined || b.order !== undefined
      ? (a.order ?? Infinity) - (b.order ?? Infinity)
      : a.category.localeCompare(b.category) || a.widget.localeCompare(b.widget),
  );
}

/** The Toolbox controls marked `@wren-container` that a control can be
 *  placed in, in Toolbox order, for a message that names some: never a row
 *  template (its controls are its rows' pattern). With `placedItself`, only
 *  those that take placed controls themselves (no slots, no flow). */
export function containerNames(
  designs: readonly DesignerControl[],
  { placedItself = false }: { readonly placedItself?: boolean } = {},
): string[] {
  return toolboxDesigns(designs)
    .filter(
      (d) =>
        d.container !== null &&
        !d.tray &&
        d.toolbox !== "hidden" &&
        d.template === undefined &&
        (!placedItself || (d.container === "place" && !d.slots.length && !d.flow)),
    )
    .map((d) => d.widget);
}

/** All built-in controls, including ones hidden from the Toolbox, in
 *  Toolbox order. Existing forms and Wren code can still resolve hidden
 *  types. */
export const BUILTIN_DESIGNS = toolboxDesigns(DESIGNER_CONTROLS.filter((c) => !c.tray));

const BUILTIN_METADATA = BUILTIN_DESIGNS.map(controlMetadata);

/** The controls offered for new placement in Wrench. */
export const CONTROL_METADATA: readonly ControlMetadata[] = BUILTIN_METADATA.filter((type) => {
  const design = DESIGNER_CONTROLS.find((control) => control.widget === type.type);
  return design?.toolbox !== "hidden";
});

/** A Toolbox control (a toolkit widget), or null for any other type name. */
export function builtinControlMetadata(type: string): ControlMetadata | null {
  return BUILTIN_METADATA.find((k) => k.type === type) ?? null;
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
  /** The rows that make it flow when it is placed (a Box's Flow). */
  readonly flowBy?: DesignFlowRows;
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

export const OTHER_SHAPE = {
  defaultSize: { width: 120, height: 60 },
  minSize: { width: 16, height: 16 },
  container: false,
  slots: [],
  open: true,
} as const;

export function controlShape(type: string): ControlShape {
  const builtin = builtinControlMetadata(type);
  if (!builtin) return { label: type, namePrefix: type, ...OTHER_SHAPE };
  return {
    label: builtin.label,
    namePrefix: builtin.namePrefix,
    defaultSize: builtin.defaultSize,
    minSize: builtin.minSize,
    container: builtin.container === true,
    ...(builtin.flow ? { flow: builtin.flow } : {}),
    ...(builtin.ownFlow ? { ownFlow: true } : {}),
    ...(builtin.design.flowBy ? { flowBy: builtin.design.flowBy } : {}),
    slots: builtin.slots ?? [],
    ...(builtin.slotList ? { slotList: builtin.slotList } : {}),
    ...(builtin.repeats ? { repeats: true } : {}),
  };
}
