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
// the same column — Home/End jump to the ends, Enter/Space activate once
// per press. That is the WAI-ARIA toolbar pattern: moving focus never
// changes the tool.
//
// Views (opt-in, for dock-panel palettes — Wrench's Toolbox, Burst's Tools):
// with `views`, the palette IS the panel's body — no frame of its own inside
// the panel's — and the list/icons choice is stored per palette and offered
// as two radio rows (`viewMenu()`) for the panel's ⋯ menu. Icon view
// keeps the 32×32 tiles but lets the palette fill its slot, laying the tiles
// out in as many columns as the width holds (an auto-fill grid; arrows follow
// the live column count). List view is one full-width row per tool — icon
// plus name, ListRow's shape at toolbox density — and Up/Down step through
// it. Each tool is ONE widget in both views, restyled on a switch, so focus,
// the tab stop and a held hover survive it. Without `views` the palette is
// the fixed, framed N-up grid it always was.

import { Style } from "../style.ts";
import { widgetStateIn } from "../host-services.ts";
import {
  computed,
  effect,
  signal,
  untrack,
  type ReadSignal,
  type Signal,
} from "../../../std/signal.ts";
import { detachedRoot } from "../../../std/internal/reactive.ts";
import { Box } from "./box.ts";
import { EmptyNote } from "./empty-note.ts";
import { Icon } from "./icon.ts";
import { Text } from "./text.ts";
import { structuralLimit } from "./structural-input-limit-error.ts";
import { Menu } from "../menu-tree.ts";
import type { WidgetEventResponse } from "../../../platform/renderer/types.ts";
import { Widget, accentColor, buttonColor, foregroundColor, transparentColor } from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { HandlerSlot, Listeners } from "../listeners.ts";
import { declarePickSource, type OpeningPick } from "../pick-sources.ts";

/** What pressing a palette item does. */
export type ToolPaletteItemKind = "tool" | "action" | "toggle";

/** One button of a tool palette. */
export interface ToolPaletteItem {
  /** Reported by the events; unique across the palette. */
  readonly id: string;
  /** Bare icon name (no `px-` prefix). */
  readonly icon: string;
  /** Tooltip and accessible name. */
  readonly label: string;
  /** Shown in the tooltip as "Label (P)". The app binds the key itself. */
  readonly shortcut?: string;
  /** `tool` (the default): one of a single-selection set, shown pressed while
   *  it is the value, reported by `onPick`. `action`: a momentary command
   *  (Burst's Place image), reported by `onAction`. `toggle`: an on/off
   *  option (Burst's Snap), shown pressed while `toggled`, reported by
   *  `onToggle`. */
  readonly kind?: ToolPaletteItemKind;
  /** With `dragTools`, whether this tool drags out (true by default; a
   *  designer's Pointer places nothing, so it does not). */
  readonly drags?: boolean;
}

/** A run of buttons; a rule separates it from the group before. */
export interface ToolPaletteGroup {
  /** Its buttons, in order. */
  readonly items: readonly ToolPaletteItem[];
  /** Names the group, for `groupVisible` and, with `own`, `groupValue`. */
  readonly id?: string;
  /** Its tools are a single-selection set of their own — sub-tools that
   *  belong to one tool, like Slide's paint tools under Paint: pressed
   *  against `groupValue(id)` and reported by `onGroupPick`. Needs an `id`. */
  readonly own?: boolean;
  /** A caption over its buttons, under the rule: whose tools these are
   *  (Wrench's Toolbox names each library's UserControls by its pack). */
  readonly label?: string;
}

/** A tool of an `own` group was picked (`onGroupPick`). */
export interface ToolPaletteGroupPick {
  /** The group's id. */
  readonly group: string;
  /** The tool's id. */
  readonly tool: string;
}

/** How a palette with `views` shows its tools. */
export type ToolPaletteView = "icons" | "list";

/** Opts a palette into list/icons views; `viewMenu()` offers the choice. */
export interface ToolPaletteViews {
  /** The choice is stored under `yore-tool-palette.<persistKey>.view`. */
  readonly persistKey: string;
  /** Before anything is stored. Default "icons". */
  readonly initial?: ToolPaletteView;
}

/** How a palette is laid out; everything else is set on it. */
export interface ToolPaletteOptions {
  /** Buttons per row. Default 2. Ignored with `views`, whose icon view fits
   *  as many columns as the width holds. */
  readonly columns?: number;
  /** Adds the list/icons views (see `viewMenu()`), drops the palette's
   *  own frame and lets it fill its slot. For a palette in a dock panel; a
   *  fixed palette leaves it out. */
  readonly views?: ToolPaletteViews;
  /** Accessible name of the palette. Default "Tools". */
  readonly label?: string;
}

/** The keys a palette cell handles itself: roving and activating. */
const TOOL_PALETTE_KEYS: readonly string[] = [
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "Enter",
  " ",
];
/** Button edge, the gap between buttons, and the palette's own padding. */
const CELL = 32;
const GAP = 2;
const PAD = 4;
/** A list-view row: its height, and the gap between rows. */
const ROW = 24;
const ROW_GAP = 1;

const VIEW_OPTIONS = [
  { value: "icons", icon: "grid-2x2", label: "Icons" },
  { value: "list", icon: "bulletlist", label: "List" },
] as const;

// Win95 faux-3D bevel — top-left highlight, bottom-right shadow. The active
// tool keeps the bevel and washes accent over it.
const BEVEL = [
  { color: accentColor(0.05), offsetX: 1, offsetY: 1, blur: 0, spread: 0, inset: true },
  { color: accentColor(0.3), offsetX: -1, offsetY: -1, blur: 0, spread: 0, inset: true },
] as const;

interface Run {
  readonly start: number;
  readonly count: number;
  /** The `own` group's id; null for the palette's own selection set. */
  readonly selection: string | null;
  /** The group's id, when it has one (its visibility). */
  readonly id: string | null;
}

interface Cell {
  readonly item: ToolPaletteItem;
  readonly widget: Box;
  readonly run: Run;
}

/**
 * A palette of tools: groups of bevelled icon buttons, laid out N-up, with an
 * options area underneath. Selection is value-only: the palette shows the
 * tool `value` names and reports a pick with `onPick`; the app decides and
 * sets `value` back. Arrow keys move between the buttons.
 *
 * @wren-control icon=brush size=76x150 min=40x40 event=Pick
 * @wren-category Bars
 */
export class ToolPalette<T extends string = string> extends Widget {
  /** Columns the keyboard walks: fixed, 1 in list view, or the icon view's
   *  live count. */
  readonly #columns: ReadSignal<number>;
  readonly #fitted: Signal<number>;
  /** The current view, or null for a fixed palette. */
  readonly #view: Signal<ToolPaletteView> | null;
  readonly #viewKey: string;
  /** The groups, a rule before each but the first; the options slot follows. */
  readonly #groupsHost = new Box().flexCol().gap(6);
  readonly #optionsSlot: Box;
  #cells: Cell[] = [];
  #runs: Run[] = [];
  /** Bumped when the groups are rebuilt, so the tab stop re-derives. */
  readonly #generation = signal(0);
  /** "No tools" while it has no buttons. */
  readonly #emptyNote = new EmptyNote(
    () => {
      this.#generation.get();
      return this.#cells.length === 0;
    },
    (note) => this.relative().child(note),
  );
  readonly #value = signal<string | null>(null);
  readonly #locked = signal<string | null>(null);
  #lockable = false;
  readonly #toggled = signal<ReadonlySet<string>>(new Set());
  readonly #optionsVisible = signal(true);
  readonly #hasOptions = signal(false);
  /** Each `own` group's value, and each named group's visibility, by id. They
   *  outlive a rebuild, so a value set before `groups` still applies. */
  readonly #groupValues = new Map<string, Signal<string | null>>();
  readonly #groupShown = new Map<string, Signal<boolean>>();
  readonly #onPick = new HandlerSlot<(tool: T) => void>();
  readonly #onGroupPick = new HandlerSlot<(pick: ToolPaletteGroupPick) => void>();
  readonly #onAction = new HandlerSlot<(id: string) => void>();
  readonly #onToggle = new HandlerSlot<(id: string) => void>();
  readonly #onLock = new HandlerSlot<(tool: T) => void>();
  /** The layouts that follow this palette's picks (`declarePickSource`). */
  readonly #pickListeners = new Listeners<(pick: OpeningPick) => void>();
  /** Whether the tools drag out (`dragTools`). */
  readonly #toolDrag = signal(false);
  /** The roving tab stop: the last cell the keyboard or a click landed on,
   *  stamped with the main tool active at the time. A tool change made
   *  elsewhere (a shortcut) moves the stop back to the new active tool. */
  readonly #rove = signal<{ readonly index: number; readonly value: string | null }>({
    index: -1,
    value: null,
  });

  /** An empty palette; give it `groups`. */
  constructor(options: ToolPaletteOptions = {}) {
    super("box");
    // A tool picked (or an action run) is used on the work area: on a phone,
    // the layout shows it. A toggle is a setting and opens nothing.
    declarePickSource(this, (listener) => {
      this.#pickListeners.add(listener);
    });
    const fixedColumns = Math.max(1, Math.round(options.columns ?? 2));
    const views = options.views ?? null;
    const viewKey = views ? `yore-tool-palette.${views.persistKey}.view` : "";
    const view = views ? signal<ToolPaletteView>(views.initial ?? "icons") : null;
    this.#view = view;
    this.#viewKey = viewKey;
    // The view the user chose is kept where the palette is shown.
    if (view)
      this.whenHostServices((services) => {
        const raw = widgetStateIn(services, "ToolPalette")?.read(viewKey);
        if (raw === "list" || raw === "icons") view.set(raw);
      });
    // The icon view's column count, from the width its grids report.
    const fitted = signal(fixedColumns);
    this.#fitted = fitted;
    this.#columns = view
      ? computed(() => (view.get() === "list" ? 1 : fitted.get()))
      : { get: () => fixedColumns };

    this.flexNone().flexCol().gap(6).boxBorder().p(PAD);
    // A fixed palette is its own framed box, exactly as wide as its columns.
    // One with views is a dock panel's body: the panel is its frame, so it
    // draws none, fills the slot and may shrink to a single column.
    if (view) this.minW(0);
    else
      this.w(fixedColumns * CELL + (fixedColumns - 1) * GAP + 2 * PAD + 2)
        .border(accentColor(0.4))
        .paintBackground(buttonColor());
    this.semantics({
      role: "toolbar",
      orientation: "vertical",
      label: options.label ?? "Tools",
    });
    this.#optionsSlot = ToolPalette.#rule().bindVisible(
      computed(() => this.#optionsVisible.get() && this.#hasOptions.get()),
    );
    this.child(this.#groupsHost).child(this.#optionsSlot);

    // One tab stop: the roved cell while it is shown and the main tool has
    // not changed since, else the active main tool, else the first cell.
    const stop = computed(() => {
      this.#generation.get();
      const roved = this.#rove.get();
      const active = this.#value.get();
      if (roved.index >= 0 && roved.value === active && this.#shown(this.#cells[roved.index]))
        return roved.index;
      const index = this.#cells.findIndex(
        (cell) =>
          (cell.item.kind ?? "tool") === "tool" &&
          cell.run.selection === null &&
          cell.item.id === active,
      );
      return Math.max(0, index);
    });
    this.own(
      effect(() => {
        // New cells need their stop even when its index did not change.
        this.#generation.get();
        const at = stop.get();
        this.#cells.forEach((cell, index) => cell.widget.tabIndex(index === at ? 0 : -1));
      }),
    );
  }

  /** The buttons, in groups a rule apart. Replacing them rebuilds every
   *  button; the value, the toggles and each group's value and visibility
   *  are kept by id. */
  groups(list: readonly ToolPaletteGroup[]): this {
    structuralLimit(
      "ToolPalette",
      list.reduce((count, group) => count + group.items.length, 0),
      128,
    );
    this.#groupList = list;
    for (const old of this.#groupsHost.childNodes) old.dispose();
    this.#cells = [];
    this.#runs = [];
    this.#rove.set({ index: -1, value: null });
    const hosts: Widget[] = [];
    for (const group of list) {
      if (!group.items.length) continue;
      const id = group.id ?? null;
      const run: Run = {
        start: this.#cells.length,
        count: group.items.length,
        selection: group.own && id !== null ? id : null,
        id,
      };
      this.#runs.push(run);
      const grid = this.#grid();
      for (const item of group.items) grid.child(this.#cell(item, run));
      const body = group.label
        ? new Box()
            .flexCol()
            .gap(4)
            .minW(0)
            .child(
              new Text(group.label)
                .style("section")
                .nowrap()
                .ellipsis()
                .minW(0)
                .tooltip(group.label),
            )
            .child(grid)
        : grid;
      const host = hosts.length === 0 ? body : ToolPalette.#rule(body);
      if (id !== null) host.bindVisible(this.#groupShownSignal(id));
      hosts.push(host);
    }
    this.#groupsHost.replaceChildren(hosts);
    this.#generation.set(untrack(() => this.#generation.get()) + 1);
    return this;
  }

  /**
   * The note shown while it has no tools ("" shows none).
   *
   * @wren-design label=Empty_Text
   * @wren-default "No tools"
   */
  empty(text: string): this {
    this.#emptyNote.set(text);
    return this;
  }

  /** The groups of tools (`groups`). */
  getGroups(): readonly ToolPaletteGroup[] {
    return this.#groupList;
  }

  #groupList: readonly ToolPaletteGroup[] = [];

  /** The note shown while it has no tools. */
  getEmpty(): string {
    return this.#emptyNote.get();
  }

  /** Follows a signal of the note shown while it has no tools (see `empty`). */
  bindEmpty(text: ReadSignal<string>): this {
    return this.own(effect(() => this.empty(text.get())));
  }

  /** Shows the palette's own tool `tool` pressed (null: none). */
  value(tool: T | null): this {
    this.#value.set(tool);
    return this;
  }

  /** The palette's active tool, or null. */
  getValue(): T | null {
    return this.#value.get() as T | null;
  }

  /** Follows a signal of the active tool (see `value`). */
  bindValue(tool: ReadSignal<T | null>): this {
    return this.own(effect(() => this.value(tool.get())));
  }

  /**
   * A tool was picked — by click or Enter/Space. Re-picking the active tool
   * reports it again; the app decides whether that means anything.
   *
   * @wren-design
   */
  onPick(handler: (tool: T) => void): this {
    this.#onPick.set(handler);
    return this;
  }

  /**
   * Lets the user drag a tool out of the palette onto a widget that allows
   * drops (a designer's surface). The drag is the toolkit's own, so its
   * outline follows the pointer, and it carries `{"tool": id}` as its data.
   */
  dragTools(on = true): this {
    this.#toolDrag.set(on);
    return this;
  }

  /** Whether the tools drag out (`dragTools`). */
  isDragTools(): boolean {
    return this.#toolDrag.get();
  }

  /** The tool the app keeps armed for repeated use (a designer's "sticky"
   *  tool): its button gets a solid accent border. Null for none. */
  locked(tool: T | null): this {
    this.#makeLockable();
    this.#locked.set(tool);
    return this;
  }

  /** The tool shown as locked, or null. */
  getLocked(): T | null {
    return this.#locked.get() as T | null;
  }

  /** Follows a signal of the locked tool (see `locked`). */
  bindLocked(tool: ReadSignal<T | null>): this {
    return this.own(effect(() => this.locked(tool.get())));
  }

  /** A tool of the palette's own set was double-clicked: the app may keep it
   *  armed (`locked`). Reported after the second click's `onPick`. */
  onLock(handler: (tool: T) => void): this {
    this.#makeLockable();
    this.#onLock.set(handler);
    return this;
  }

  /** Shows `tool` pressed in the `own` group `group` (null: none). */
  groupValue(group: string, tool: string | null): this {
    this.#groupValueSignal(group).set(tool);
    return this;
  }

  /** The pressed tool of the `own` group `group`, or null. */
  getGroupValue(group: string): string | null {
    return this.#groupValueSignal(group).get();
  }

  /** A tool of an `own` group was picked. */
  onGroupPick(handler: (pick: ToolPaletteGroupPick) => void): this {
    this.#onGroupPick.set(handler);
    return this;
  }

  /** Shows or hides the group `group`, its rule included; a hidden group
   *  leaves the keyboard order. */
  groupVisible(group: string, on: boolean): this {
    this.#groupShownSignal(group).set(on);
    return this;
  }

  /** Whether the group `group` is shown. */
  isGroupVisible(group: string): boolean {
    return this.#groupShownSignal(group).get();
  }

  /** An `action` item was pressed. */
  onAction(handler: (id: string) => void): this {
    this.#onAction.set(handler);
    return this;
  }

  /** Shows the `toggle` item `id` pressed or not. */
  toggled(id: string, on: boolean): this {
    // Untracked: an effect that calls this must not depend on every toggle.
    const next = new Set(untrack(() => this.#toggled.get()));
    if (on) next.add(id);
    else next.delete(id);
    this.#toggled.set(next);
    return this;
  }

  /** Whether the `toggle` item `id` shows pressed. */
  isToggled(id: string): boolean {
    return this.#toggled.get().has(id);
  }

  /** A `toggle` item was pressed: the app flips its option and sets
   *  `toggled` back. */
  onToggle(handler: (id: string) => void): this {
    this.#onToggle.set(handler);
    return this;
  }

  /** The Icons / List choice as radio items, for the ⋯ menu of the dock
   *  panel the palette fills (`DockPanelSpec.menu`): picking one keeps the
   *  menu open and moves the mark. Empty without `views`. */
  viewMenu(): Menu {
    const menu = new Menu();
    const view = this.#view;
    if (!view) return menu;
    for (const option of VIEW_OPTIONS)
      menu.add(
        new Menu(option.label)
          .icon(option.icon)
          .indicator("radio")
          .keepOpen()
          .bindChecked(computed(() => view.get() === option.value))
          .onClick(() => {
            view.set(option.value);
            widgetStateIn(this.hostServices, "ToolPalette")?.write(this.#viewKey, option.value);
          }),
      );
    return menu;
  }

  /** The area under the tools — size pips, fill modes, a colour and a
   *  slider — separated from them by the same rule as a group. Replaces what
   *  it held before. */
  options(content: Widget): this {
    for (const old of this.#optionsSlot.childNodes) old.dispose();
    this.#optionsSlot.replaceChildren([content]);
    this.#hasOptions.set(true);
    return this;
  }

  /** Shows or hides the options area, its rule included. */
  optionsVisible(on: boolean): this {
    this.#optionsVisible.set(on);
    return this;
  }

  /** Whether the options area is shown (when it has content). */
  isOptionsVisible(): boolean {
    return this.#optionsVisible.get();
  }

  /** Follows a signal of the options area's visibility (see
   *  `optionsVisible`). */
  bindOptionsVisible(on: ReadSignal<boolean>): this {
    return this.own(effect(() => this.optionsVisible(on.get())));
  }

  static #rule(content?: Widget): Box {
    const rule = new Box().flexCol().borderTop(accentColor(0.18)).padT(4);
    return content ? rule.child(content) : rule;
  }

  #shown(cell: Cell | undefined): boolean {
    return !!cell && this.#runShown(cell.run);
  }

  #runShown(run: Run): boolean {
    return run.id === null || this.#groupShownSignal(run.id).get();
  }

  #runValue(run: Run): string | null {
    return run.selection === null ? this.#value.get() : this.#groupValueSignal(run.selection).get();
  }

  #groupValueSignal(group: string): Signal<string | null> {
    let value = this.#groupValues.get(group);
    if (!value) this.#groupValues.set(group, (value = signal<string | null>(null)));
    return value;
  }

  #groupShownSignal(group: string): Signal<boolean> {
    let shown = this.#groupShown.get(group);
    if (!shown) this.#groupShown.set(group, (shown = signal(true)));
    return shown;
  }

  /** One group's grid: fixed columns, or the views' auto-fill / list. */
  #grid(): Box {
    const grid = new Box();
    const view = this.#view;
    if (!view) {
      const columns = this.#columns.get();
      return grid.gridCols(columns).gap(GAP);
    }
    grid.own(
      effect(() => {
        if (view.get() === "list") grid.gridCols(1).gap(ROW_GAP);
        else grid.gridAutoFill(CELL).gap(GAP);
      }),
    );
    // Every group's grid spans the palette, so any one reports the count.
    // A hidden group reports 0 — not a width.
    grid.onResize(({ id, width }) => {
      if (id !== grid.id || width <= 0) return;
      this.#fitted.set(Math.max(1, Math.floor((width + GAP) / (CELL + GAP))));
    });
    return grid;
  }

  #cell(item: ToolPaletteItem, run: Run): Box {
    const index = this.#cells.length;
    const icon = new Icon(item.icon).w(22).h(22).flexNone();
    const face = widgetKernel(
      new Box()
        .w(CELL)
        .h(CELL)
        .boxBorder()
        .flexRow()
        .items("center")
        .justify("center")
        .background(buttonColor())
        .border(accentColor(0.4))
        .shadows(BEVEL)
        .foreground(foregroundColor(0.85))
        .cursor("pointer")
        .tooltip(item.shortcut ? `${item.label} (${item.shortcut})` : item.label),
    )
      .semantics({ role: "button", label: item.label, focusable: true, tabIndex: -1 })
      .child(icon)
      .hover(new Style().background(accentColor(0.1)))
      .focusStyle(new Style().focusRing());

    const view = this.#view;
    if (view) {
      // List view: the name beside the icon, on a flat row. The transparent
      // border keeps the row's box when the locked tool's accent border
      // lands on it.
      const name = new Text(item.label).minW(0).nowrap().ellipsis();
      face.child(name);
      face.own(
        effect(() => {
          const list = view.get() === "list";
          name.hidden(!list);
          if (list) {
            face
              .w("auto")
              .h(ROW)
              .justify("start")
              .gap(6)
              .padX(4)
              .background(transparentColor())
              .border(transparentColor())
              .shadows([]);
            icon.w(16).h(16);
          } else {
            face
              .w(CELL)
              .h(CELL)
              .justify("center")
              .gap(0)
              .padX(0)
              .background(buttonColor())
              .border(accentColor(0.4))
              .shadows(BEVEL);
            icon.w(22).h(22);
          }
        }),
      );
    }

    const id = item.id;
    // A tool drags out through the toolkit's drag (drag-drop.ts), which draws
    // the outline that follows the pointer and swallows the release's click.
    if ((item.kind ?? "tool") === "tool" && item.drags !== false)
      face.dragData({ tool: id }).own(effect(() => face.draggable(this.#toolDrag.get())));
    if (item.kind === "toggle") {
      face
        .bindPressed(computed(() => this.#toggled.get().has(id)))
        .selectedStyle(new Style().background(accentColor(0.22)));
    } else if (item.kind !== "action") {
      face
        .bindPressed(computed(() => this.#runValue(run) === id))
        .selectedStyle(new Style().background(accentColor(0.22)));
      if (this.#lockable && run.selection === null) this.#lockFace(face, id);
    }

    // The keys a cell handles itself (roving, activating); every other key,
    // a tool's letter or Delete, still reaches the commands that own it.
    widgetKernel(face).interactions({ localKeys: TOOL_PALETTE_KEYS });
    widgetKernel(
      face.onClick((sample) => {
        this.#roveTo(index);
        this.#activate(index);
        // The second click of a double-click: pick first, then lock.
        if (sample.clickCount > 1 && (item.kind ?? "tool") === "tool" && run.selection === null)
          this.#onLock.get()?.(item.id as T);
      }),
    ).onKeyEvent((event): WidgetEventResponse | undefined => {
      if (event.kind !== "down" || event.composing) return;
      const { ctrl, meta, alt } = event.modifiers;
      if (ctrl || meta || alt) return;
      if (event.key === "Enter" || event.key === " ") {
        // One activation per press. A held Space must not re-fire an
        // action or toggle (Burst's Place image, Snap) on each repeat.
        if (!event.repeat) this.#activate(index);
        return { type: "consume" };
      }
      const next = this.#neighbour(index, event.key);
      if (next === null) return;
      if (next !== index) {
        this.#roveTo(next);
        this.#cells[next]?.widget.focus();
      }
      return { type: "consume" };
    });

    this.#cells.push({ item, widget: face, run });
    return face;
  }

  /** A palette that locks (`locked`, `bindLocked` or `onLock` was used)
   *  marks its locked tool. The border joins the pressed wash in the one
   *  selected style, so a palette that never locks is left without it. */
  #lockFace(face: Box, id: string): void {
    face
      .bindSelected(computed(() => this.#locked.get() === id))
      .selectedStyle(new Style().border(accentColor(0.95)));
  }

  #makeLockable(): void {
    if (this.#lockable) return;
    this.#lockable = true;
    // Its own root: `bindLocked` calls this from inside its effect, whose next
    // run would otherwise dispose the bindings made here.
    detachedRoot(() => {
      for (const cell of this.#cells)
        if ((cell.item.kind ?? "tool") === "tool" && cell.run.selection === null)
          this.#lockFace(cell.widget, cell.item.id);
    });
  }

  #roveTo(index: number): void {
    this.#rove.set({ index, value: this.#value.get() });
  }

  #activate(index: number): void {
    const cell = this.#cells[index];
    if (!cell) return;
    const { item, run } = cell;
    if (item.kind === "toggle") {
      this.#onToggle.get()?.(item.id);
      return;
    }
    if (item.kind === "action") this.#onAction.get()?.(item.id);
    else if (run.selection === null) this.#onPick.get()?.(item.id as T);
    else this.#onGroupPick.get()?.({ group: run.selection, tool: item.id });
    for (const listener of this.#pickListeners.values()) listener({ branch: false });
  }

  /** The cell a navigation key moves to, `index` itself at an edge, or null
   *  for a key the palette does not navigate with. Hidden groups are skipped. */
  #neighbour(index: number, key: string): number | null {
    const order = this.#cells.flatMap((cell, at) => (this.#shown(cell) ? [at] : []));
    const here = order.indexOf(index);
    if (key === "Home") return order[0] ?? index;
    if (key === "End") return order.at(-1) ?? index;
    if (key === "ArrowLeft") return order[Math.max(0, here - 1)] ?? index;
    if (key === "ArrowRight") return order[Math.min(order.length - 1, here + 1)] ?? index;
    if (key !== "ArrowUp" && key !== "ArrowDown") return null;
    const up = key === "ArrowUp";
    const runs = this.#runs.filter((run) => this.#runShown(run));
    const runIndex = runs.findIndex((run) => index >= run.start && index < run.start + run.count);
    const run = runs[runIndex];
    if (!run) return index;
    const columns = this.#columns.get();
    const offset = index - run.start;
    const column = offset % columns;
    const row = Math.floor(offset / columns);
    const rows = Math.ceil(run.count / columns);
    const target = up ? row - 1 : row + 1;
    if (target >= 0 && target < rows)
      return run.start + Math.min(target * columns + column, run.count - 1);
    const other = runs[runIndex + (up ? -1 : 1)];
    if (!other) return index;
    const base = up ? (Math.ceil(other.count / columns) - 1) * columns : 0;
    return other.start + Math.min(base + column, other.count - 1);
  }
}
