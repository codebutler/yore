// Retained ToolPalette widget — the one tool palette (Brush, Burst, Slide;
// Wrench's Toolbox next).
//
// A column of groups of 32×32 bevelled icon buttons, laid out N-up, with an
// optional options slot underneath (Brush's size pips, Burst's Place/Snap,
// Slide's paint tools). The face is Brush's: the Win95 bevel over the button
// colour, an accent wash on hover, and a stronger wash on the active tool.
//
// Selection is value-only. The palette paints the tool `value` names and
// reports a pick through `onPick`; the app decides whether the tool changes
// and writes it back into `value`. Keyboard shortcuts stay in each app's own
// keymap; the palette only shows them in the tooltip.
//
// Keyboard: the palette is ONE tab stop (the active tool, else the first
// item). Arrow keys rove the focus — Left/Right step through the items in
// order, Up/Down move a row inside a group and cross into the next group at
// the same column — Home/End jump to the ends, Enter/Space activate. That is
// the WAI-ARIA toolbar pattern: moving focus never changes the tool.

import { computed, effect, signal, type ReadSignal } from "../reactive.ts";
import { Box } from "./box.ts";
import { Icon } from "./icon.ts";
import type { WidgetEventResponse } from "../../platform/renderer/types.ts";
import { type Widget, accentColor, buttonColor, foregroundColor } from "./widget.ts";

interface ToolPaletteItemBase {
  readonly id: string;
  /** Bare icon name (no `px-` prefix). */
  readonly icon: string;
  /** Tooltip and accessible name. */
  readonly label: string;
  /** Shown in the tooltip as "Label (P)". The app binds the key itself. */
  readonly shortcut?: string;
}

/** A tool: one of a single-selection set, shown pressed while it is `value`. */
export interface ToolPaletteTool<T extends string = string> extends ToolPaletteItemBase {
  readonly kind?: "tool";
  readonly id: T;
}

/** A momentary command that shares the palette's face (Burst's Place image). */
export interface ToolPaletteAction extends ToolPaletteItemBase {
  readonly kind: "action";
  readonly onPress: () => void;
}

/** An on/off option that shares the palette's face (Burst's Snap). */
export interface ToolPaletteToggle extends ToolPaletteItemBase {
  readonly kind: "toggle";
  readonly pressed: ReadSignal<boolean>;
  readonly onToggle: () => void;
}

export type ToolPaletteItem<T extends string = string> =
  | ToolPaletteTool<T>
  | ToolPaletteAction
  | ToolPaletteToggle;

export interface ToolPaletteOptions<T extends string> {
  /** Groups render in order, a rule between each. */
  readonly groups: readonly (readonly ToolPaletteItem<T>[])[];
  /** The active tool; null when none is (Wrench's pointer is a tool, so it
   *  rarely is). */
  readonly value: ReadSignal<T | null> | ReadSignal<T>;
  /** A tool was picked — by click or Enter/Space. Re-picking the active tool
   *  reports it again; the app decides whether that means anything. */
  readonly onPick: (tool: T) => void;
  /** Buttons per row. Default 2. */
  readonly columns?: number;
  /** Accessible name of the palette. Default "Tools". */
  readonly label?: string;
}

/** Button edge, the gap between buttons, and the palette's own padding. */
const CELL = 32;
const GAP = 2;
const PAD = 4;

// Win95 faux-3D bevel — top-left highlight, bottom-right shadow. The active
// tool keeps the bevel and washes accent over it.
const BEVEL = [
  { color: accentColor(0.05), offsetX: 1, offsetY: 1, blur: 0, spread: 0, inset: true },
  { color: accentColor(0.3), offsetX: -1, offsetY: -1, blur: 0, spread: 0, inset: true },
] as const;

interface Cell {
  readonly item: ToolPaletteItem<string>;
  readonly widget: Box;
}

interface Run {
  readonly start: number;
  readonly count: number;
}

export class ToolPalette<T extends string = string> extends Box {
  readonly #columns: number;
  readonly #cells: Cell[] = [];
  readonly #runs: Run[] = [];
  readonly #value: ReadSignal<T | null>;
  readonly #onPick: (tool: T) => void;
  /** The roving tab stop: the last cell the keyboard or a click landed on,
   *  stamped with the tool active at the time. A tool change made elsewhere
   *  (a shortcut) moves the stop back to the new active tool. */
  readonly #rove = signal<{ readonly index: number; readonly value: T | null }>({
    index: -1,
    value: null,
  });

  constructor(options: ToolPaletteOptions<T>) {
    super();
    this.#columns = Math.max(1, Math.round(options.columns ?? 2));
    this.#value = options.value as ReadSignal<T | null>;
    this.#onPick = options.onPick;
    const inner = this.#columns * CELL + (this.#columns - 1) * GAP;

    this.flexNone()
      .flexCol()
      .gap(6)
      .w(inner + 2 * PAD + 2)
      .boxBorder()
      .border(accentColor(0.4))
      .bg(buttonColor())
      .p(PAD)
      .semantics({
        role: "toolbar",
        orientation: "vertical",
        label: options.label ?? "Tools",
      });

    options.groups.forEach((group, index) => {
      if (!group.length) return;
      const start = this.#cells.length;
      const grid = new Box().gridCols(this.#columns).gap(GAP);
      for (const item of group) grid.child(this.#cell(item as ToolPaletteItem<string>));
      this.#runs.push({ start, count: group.length });
      this.child(index === 0 ? grid : ToolPalette.#rule(grid));
    });

    // One tab stop: the roved cell, else the active tool, else the first.
    const stop = computed(() => {
      const roved = this.#rove.get();
      const active = this.#value.get();
      if (roved.index >= 0 && roved.value === active) return roved.index;
      const index = this.#cells.findIndex(
        (cell) => (cell.item.kind ?? "tool") === "tool" && cell.item.id === active,
      );
      return Math.max(0, index);
    });
    this.own(
      effect(() => {
        const at = stop.get();
        this.#cells.forEach((cell, index) => cell.widget.tabIndex(index === at ? 0 : -1));
      }),
    );
  }

  /** The area under the tools — size pips, fill modes, a colour and a slider.
   *  Separated from the tools by the same rule as a group. `visible` hides the
   *  slot, rule included (Slide shows its paint tools only in Paint). */
  options(content: Widget, opts: { visible?: ReadSignal<boolean> } = {}): this {
    const slot = ToolPalette.#rule(content);
    if (opts.visible) slot.bindVisible(opts.visible);
    return this.child(slot);
  }

  static #rule(content: Widget): Box {
    return new Box().flexCol().borderTop(accentColor(0.18)).padT(4).child(content);
  }

  #cell(item: ToolPaletteItem<string>): Box {
    const index = this.#cells.length;
    const kind = item.kind ?? "tool";
    const face = new Box()
      .w(CELL)
      .h(CELL)
      .boxBorder()
      .flexRow()
      .items("center")
      .justify("center")
      .bg(buttonColor())
      .border(accentColor(0.4))
      .shadows(BEVEL)
      .color(foregroundColor(0.85))
      .cursor("pointer")
      .tooltip(item.shortcut ? `${item.label} (${item.shortcut})` : item.label)
      .semantics({ role: "button", label: item.label, focusable: true, tabIndex: -1 })
      .child(new Icon(item.icon).w(22).h(22).flexNone())
      .hover((style) => style.bg(accentColor(0.1)))
      .focusStyle((style) => style.outline(accentColor(0.85), 1, -3, "dotted"));

    if (kind === "tool") {
      const id = item.id;
      face.pressed(
        computed(() => this.#value.get() === id),
        (style) => style.bg(accentColor(0.22)),
      );
    } else if (item.kind === "toggle") {
      face.pressed(item.pressed, (style) => style.bg(accentColor(0.22)));
    }

    face
      .onClick(() => {
        this.#roveTo(index);
        this.#activate(index);
      })
      .onKeyEvent((event): WidgetEventResponse | void => {
        if (event.kind !== "down" || event.composing) return;
        const { ctrl, meta, alt } = event.modifiers;
        if (ctrl || meta || alt) return;
        if (event.key === "Enter" || event.key === " ") {
          this.#activate(index);
          return { type: "consume" };
        }
        const next = this.#neighbour(index, event.key);
        if (next === null) return;
        if (next !== index) {
          this.#roveTo(next);
          this.#cells[next].widget.focus();
        }
        return { type: "consume" };
      });

    this.#cells.push({ item, widget: face });
    return face;
  }

  #roveTo(index: number): void {
    this.#rove.set({ index, value: this.#value.get() });
  }

  #activate(index: number): void {
    const item = this.#cells[index]?.item;
    if (!item) return;
    if (item.kind === "action") item.onPress();
    else if (item.kind === "toggle") item.onToggle();
    else this.#onPick(item.id as T);
  }

  /** The cell a navigation key moves to, `index` itself at an edge, or null
   *  for a key the palette does not navigate with. */
  #neighbour(index: number, key: string): number | null {
    const last = this.#cells.length - 1;
    if (key === "Home") return 0;
    if (key === "End") return last;
    if (key === "ArrowLeft") return Math.max(0, index - 1);
    if (key === "ArrowRight") return Math.min(last, index + 1);
    if (key !== "ArrowUp" && key !== "ArrowDown") return null;
    const up = key === "ArrowUp";
    const runIndex = this.#runs.findIndex(
      (run) => index >= run.start && index < run.start + run.count,
    );
    const run = this.#runs[runIndex];
    const offset = index - run.start;
    const column = offset % this.#columns;
    const row = Math.floor(offset / this.#columns);
    const rows = Math.ceil(run.count / this.#columns);
    const target = up ? row - 1 : row + 1;
    if (target >= 0 && target < rows)
      return run.start + Math.min(target * this.#columns + column, run.count - 1);
    const other = this.#runs[runIndex + (up ? -1 : 1)];
    if (!other) return index;
    const base = up ? (Math.ceil(other.count / this.#columns) - 1) * this.#columns : 0;
    return other.start + Math.min(base + column, other.count - 1);
  }
}
