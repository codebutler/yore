// How a program's windows belong together: which one leads, and where each
// other is docked. A program that cannot place its own windows (a Wayland
// one) tells the desktop, which docks and moves them.

export interface WindowGroupPlace {
  /** The window's own name in its group, and the group's. */
  readonly name: string;
  readonly group: string;
  readonly lead: boolean;
  /** The member it is docked to, by name; null: none. */
  readonly dockTo: string | null;
  readonly side: "top" | "bottom" | "left" | "right";
  readonly align: "start" | "center" | "end";
  /** Whether it takes the height of the column it is docked beside, and the
   *  width of what it is docked under. */
  readonly fitHeight: boolean;
  readonly fitWidth: boolean;
}

const SIDES = ["top", "bottom", "left", "right"] as const;
const ALIGNS = ["start", "center", "end"] as const;

export const dockSide = (value: string): WindowGroupPlace["side"] =>
  SIDES.find((side) => side === value) ?? "bottom";
export const dockAlign = (value: string): WindowGroupPlace["align"] =>
  ALIGNS.find((align) => align === value) ?? "start";
