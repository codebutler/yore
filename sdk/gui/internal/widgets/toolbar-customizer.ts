// toolbar-customizer.ts — the Customize Toolbar sheet's body, like Firefox's:
// a well of everything that can be placed (every command and toolbar item of
// the window, plus Separator, Space and Flexible Space), a live copy of the
// toolbar to drag items onto, off, and along, the Show: Icons / Icons and
// Text choice, and Reset.
//
// One implementation serves both forms. `new ToolbarCustomizer(window)` is the
// window's own sheet (its window host's `customizeToolbar` opens it);
// `new ToolbarCustomizer(model)` is the same widget over a model the caller
// keeps — Wrench's designer arranges a form's toolbar this way. The widget
// never changes anything itself: every edit is reported to `model.onChange`
// and read back through the model's signals.
//
// Keys: the well and the toolbar copy are one Tab stop each. In the well,
// arrows move the selection and Enter appends it to the toolbar. In the
// toolbar copy, arrows move the selection, Alt+←/→ moves the selected entry,
// and Delete or Backspace removes it.

import { applyReorder } from "../../drag-reorder.ts";
import { COMMAND_PALETTE_ID } from "../palette-model.ts";
import { Style } from "../style.ts";
import { addEntry, moveEntry, removeAt, TOOLBAR_SPACERS } from "../toolbar-arrangement.ts";
import type { ToolbarEntry, ToolbarLabels } from "../../toolbar-item.ts";
import {
  computed,
  effect,
  root,
  signal,
  untrack,
  type Dispose,
  type ReadSignal,
} from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { Icon } from "./icon.ts";
import { Segmented } from "./segmented.ts";
import { Text } from "./text.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { Window, windowSystem } from "./window.ts";
import { accentColor, buttonColor, foregroundColor, type Widget } from "./widget.ts";

/** One thing the Customize sheet offers for the toolbar: a command or a
 *  toolbar item. */
export interface ToolbarOffer {
  /** The id the arrangement names it by. */
  readonly id: string;
  /** What it is called in the well and as a tooltip. */
  readonly label: string;
  /** Its glyph, or null for none. */
  readonly icon: string | null;
  /** The heading it is listed under. */
  readonly group: string;
}

/** An edit the sheet asks for; only the fields that change are present. */
export interface ToolbarCustomizerChange {
  /** The new arrangement. */
  readonly entries?: readonly ToolbarEntry[];
  /** The new labels style. */
  readonly labels?: ToolbarLabels;
  /** Hidden (true) or shown (false). Reset shows a hidden toolbar. */
  readonly hidden?: boolean;
}

/** What a toolbar customizer arranges, and where its edits go. */
export interface ToolbarCustomizerModel {
  /** Everything that can be placed (spacers are always offered besides). */
  readonly items: ReadSignal<readonly ToolbarOffer[]>;
  /** The toolbar's arrangement now. */
  readonly entries: ReadSignal<readonly ToolbarEntry[]>;
  /** How the toolbar's buttons look now. */
  readonly labels: ReadSignal<ToolbarLabels>;
  /** What Reset goes back to. */
  readonly defaults: {
    readonly entries: readonly ToolbarEntry[];
    readonly labels: ToolbarLabels;
  };
  /** Asks for an edit; the signals above then say what the toolbar became. */
  onChange(change: ToolbarCustomizerChange): void;
}

const SPACER_OFFERS: readonly ToolbarOffer[] = [
  { id: "separator", label: "Separator", icon: null, group: "Spacing" },
  { id: "space", label: "Space", icon: null, group: "Spacing" },
  { id: "flexible-space", label: "Flexible Space", icon: null, group: "Spacing" },
];

const WELL_PREFIX = "well:";
const BAR_PREFIX = "bar:";
const PLACED_OPACITY = 0.4;
let serial = 0;

/** The commands and items of a window that can be placed on its toolbar:
 *  every one but the frame's own Window commands and the Toolbar commands
 *  (the Command Palette command is placeable). */
export function toolbarOffersOf(win: Window): ToolbarOffer[] {
  const offers: ToolbarOffer[] = [];
  for (const command of win.commands()) {
    const id = command.id;
    if (id !== COMMAND_PALETTE_ID && (id.startsWith("window.") || id.startsWith("toolbar.")))
      continue;
    const label = command.getLabel();
    if (label === "") continue;
    offers.push({ id, label, icon: command.getIcon(), group: command.getGroup() || "Commands" });
  }
  for (const item of win.toolbarItems())
    offers.push({ id: item.id, label: item.getLabel(), icon: item.getIcon(), group: "Items" });
  return offers;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((entry, i) => entry === b[i]);
}

/** The model of a window's own toolbar. An arrangement or labels style equal
 *  to the app's default is saved as "the default", so a later change of the
 *  app's default still reaches the user. */
function windowModel(win: Window): ToolbarCustomizerModel {
  const defaults = untrack(() => windowSystem(win).toolbarDefaults()) ?? {
    entries: [],
    labels: "icons" as ToolbarLabels,
  };
  return {
    items: computed(() => toolbarOffersOf(win)),
    entries: computed(() => win.toolbarEntries()),
    labels: computed(() => win.toolbarLabels()),
    defaults,
    onChange({ entries, labels, hidden }) {
      if (entries) win.setToolbarEntries(sameList(entries, defaults.entries) ? null : entries);
      if (labels) win.setToolbarLabels(labels === defaults.labels ? null : labels);
      if (hidden !== undefined) win.setToolbarHidden(hidden ? true : null);
    },
  };
}

/**
 * The Customize Toolbar sheet's body. See the file comment.
 */
export class ToolbarCustomizer extends Box {
  readonly #model: ToolbarCustomizerModel;
  readonly #mime = `application/x-yore-toolbar-${String(++serial)}`;
  readonly #wellSelection = signal<string | null>(null);
  readonly #barSelection = signal<number | null>(null);
  /** The well: every offer, grouped (a drop on it removes an entry). */
  readonly well: Box;
  /** The live copy of the toolbar (a drop on it adds or moves an entry). */
  readonly bar: Box;
  #wellOrder: readonly string[] = [];
  #wellFocused = false;
  readonly #wellFocusHandlers: ((focused: boolean) => void)[] = [];

  /** Makes the sheet body for a window's own toolbar, or over a model. */
  constructor(source: Window | ToolbarCustomizerModel) {
    super();
    // The window's model reads live signals: its own root, ended with the sheet.
    const model =
      source instanceof Window
        ? root((dispose) => {
            this.own(dispose);
            return windowModel(source);
          })
        : source;
    this.#model = model;
    this.flow("column").gap(8).p(12).minW(0);

    const focusRing = new Style().focusRing();
    this.well = new Box()
      .flow("column")
      .gap(6)
      .p(6)
      .minH(120)
      .maxH(220)
      .scrollY()
      .border(foregroundColor(0.25))
      .rounded(3)
      .focusStop()
      .focusStyle(focusRing)
      .reorderable({ axis: "x", mime: this.#mime })
      .onItemAdopt((move) => {
        this.#adoptIntoWell(move.item);
      })
      .onKeyStroke((key) => this.#wellKey(key.kind, key.key))
      .onFocusChange((focused) => {
        this.#wellFocused = focused;
        for (const handler of this.#wellFocusHandlers.slice()) handler(focused);
      });
    this.bar = new Box()
      .flow("row")
      .wrap()
      .items("center")
      .gap(4)
      .p(6)
      .minH(40)
      .border(foregroundColor(0.25), 1, "dashed")
      .rounded(3)
      .focusStop()
      .focusStyle(focusRing)
      .reorderable({ axis: "x", mime: this.#mime })
      .onItemReorder((move) => {
        this.#reorderInBar(move.item, move.target, move.after);
      })
      .onItemAdopt((move) => {
        this.#adoptIntoBar(move.item, move.target, move.after);
      })
      .onKeyStroke((key) => this.#barKey(key.kind, key.key, key.alt));

    widgetKernel(this.well).semantics({
      role: "listbox",
      label: "Items for the toolbar",
      focusable: true,
    });
    widgetKernel(this.bar).semantics({ role: "listbox", label: "Toolbar", focusable: true });

    const labels = new Segmented<ToolbarLabels>(
      [
        { value: "icons", label: "Icons" },
        { value: "icons-and-text", label: "Icons and Text" },
      ],
      { variant: "pill" },
    )
      // A dialog's control at the dialog's type size. Its segments share the
      // bar's width equally and take none of their own, so the bar is given
      // one that fits "Icons and Text" on a line.
      .flexNone()
      .w(240)
      .bindValue(model.labels)
      .onChange((value) => {
        model.onChange({ labels: value });
      });
    const reset = new Button("Reset")
      .tooltip("Put the toolbar back the way the app made it")
      .onClick(() => void this.reset());

    this.children([
      new Text("Drag items onto the toolbar, off it to remove them, and along it to reorder."),
      this.well,
      new Text("Toolbar").style("section"),
      this.bar,
      new Box()
        .flow("row")
        .items("center")
        .gap(8)
        .children([new Text("Show:"), labels, new Box().grow(), reset]),
    ]);

    this.own(
      effect(() => {
        const offers = [...model.items.get(), ...SPACER_OFFERS];
        const entries = model.entries.get();
        const labelStyle = model.labels.get();
        const wellSelected = this.#wellSelection.get();
        const barSelected = this.#barSelection.get();
        untrack(() => {
          if (barSelected !== null && barSelected >= entries.length)
            this.#barSelection.set(entries.length ? entries.length - 1 : null);
          this.#renderWell(offers, entries, wellSelected);
          this.#renderBar(offers, entries, labelStyle, barSelected);
        });
      }),
    );
  }

  /** Puts a command, item or spacer on the toolbar at `at` (the end when
   *  absent). A command or item already there moves instead. */
  add(id: string, at?: number): this {
    const entries = this.#entries();
    const index = Math.max(0, Math.min(at ?? entries.length, entries.length));
    let next: ToolbarEntry[];
    let selected: number;
    const from = TOOLBAR_SPACERS.has(id) ? -1 : entries.indexOf(id);
    if (from >= 0) {
      selected = from < index ? index - 1 : index;
      next = moveEntry(entries, from, selected);
    } else {
      next = addEntry(entries, id, index);
      selected = index;
    }
    this.#model.onChange({ entries: next });
    this.#barSelection.set(selected);
    return this;
  }

  /** Takes the entry at `index` off the toolbar. */
  removeAt(index: number): this {
    const entries = this.#entries();
    if (index < 0 || index >= entries.length) return this;
    const next = removeAt(entries, index);
    this.#model.onChange({ entries: next });
    this.#barSelection.set(next.length ? Math.min(index, next.length - 1) : null);
    return this;
  }

  /** Moves the selected toolbar entry `delta` places along. */
  moveSelected(delta: number): this {
    const index = untrack(() => this.#barSelection.get());
    if (index === null) return this;
    const entries = this.#entries();
    const to = Math.max(0, Math.min(index + delta, entries.length - 1));
    if (to === index) return this;
    this.#model.onChange({ entries: moveEntry(entries, index, to) });
    this.#barSelection.set(to);
    return this;
  }

  /** Puts the arrangement and labels back to the default and shows the toolbar. */
  reset(): this {
    const { defaults } = this.#model;
    this.#barSelection.set(null);
    this.#model.onChange({
      entries: defaults.entries.slice(),
      labels: defaults.labels,
      hidden: false,
    });
    return this;
  }

  /** Selects an item of the well (Enter then appends it). */
  selectWell(id: string | null): this {
    this.#wellSelection.set(id);
    return this;
  }

  /** Selects an entry of the toolbar copy (Delete removes it, Alt+←/→ moves it). */
  selectBar(index: number | null): this {
    this.#barSelection.set(index);
    return this;
  }

  /** Hears the well gaining (true) or losing (false) the focus. A sheet whose
   *  own Enter would close it listens, to put a key handler of its own above
   *  that one while the well has the focus. Returns what stops listening. */
  onWellFocusChange(handler: (focused: boolean) => void): Dispose {
    this.#wellFocusHandlers.push(handler);
    return () => {
      const at = this.#wellFocusHandlers.indexOf(handler);
      if (at >= 0) this.#wellFocusHandlers.splice(at, 1);
    };
  }

  /** Whether the well has the focus. */
  wellFocused(): boolean {
    return this.#wellFocused;
  }

  /** Appends the selected well item to the toolbar (Enter); false when none is selected. */
  addSelectedWell(): boolean {
    const id = untrack(() => this.#wellSelection.get());
    if (id === null) return false;
    this.add(id);
    return true;
  }

  /** The selected toolbar entry's place, or null. */
  selectedBar(): number | null {
    return untrack(() => this.#barSelection.get());
  }

  /** The id of the selected well item, or null. */
  selectedWell(): string | null {
    return untrack(() => this.#wellSelection.get());
  }

  #entries(): readonly ToolbarEntry[] {
    return untrack(() => this.#model.entries.get());
  }

  // ── Keys ───────────────────────────────────────────────────────────────

  #wellKey(kind: "down" | "up", key: string) {
    if (kind !== "down") return;
    const order = this.#wellOrder;
    const current = untrack(() => this.#wellSelection.get());
    const at = current === null ? -1 : order.indexOf(current);
    switch (key) {
      case "ArrowDown":
      case "ArrowRight":
        if (order.length) {
          const next = order[Math.min(at + 1, order.length - 1)];
          if (next !== undefined) this.#wellSelection.set(next);
        }
        return { type: "consume" as const };
      case "ArrowUp":
      case "ArrowLeft":
        if (order.length) {
          const previous = order[Math.max(at - 1, 0)];
          if (previous !== undefined) this.#wellSelection.set(previous);
        }
        return { type: "consume" as const };
      case "Enter":
        if (!this.addSelectedWell()) return;
        return { type: "consume" as const };
    }
    return undefined;
  }

  #barKey(kind: "down" | "up", key: string, alt: boolean) {
    if (kind !== "down") return;
    const entries = this.#entries();
    const current = untrack(() => this.#barSelection.get());
    switch (key) {
      case "ArrowLeft":
      case "ArrowRight": {
        const step = key === "ArrowLeft" ? -1 : 1;
        if (alt) this.moveSelected(step);
        else if (entries.length)
          this.#barSelection.set(
            Math.max(
              0,
              Math.min((current ?? (step < 0 ? entries.length : -1)) + step, entries.length - 1),
            ),
          );
        return { type: "consume" as const };
      }
      case "Delete":
      case "Backspace":
        if (current === null) return;
        this.removeAt(current);
        return { type: "consume" as const };
    }
    return undefined;
  }

  // ── Drops ──────────────────────────────────────────────────────────────

  #adoptIntoBar(item: string, target: string | null, after: boolean): void {
    if (!item.startsWith(WELL_PREFIX)) return;
    const entries = this.#entries();
    let at = entries.length;
    if (target?.startsWith(BAR_PREFIX))
      at = Number(target.slice(BAR_PREFIX.length)) + (after ? 1 : 0);
    this.add(item.slice(WELL_PREFIX.length), at);
  }

  #adoptIntoWell(item: string): void {
    if (item.startsWith(BAR_PREFIX)) this.removeAt(Number(item.slice(BAR_PREFIX.length)));
  }

  #reorderInBar(item: string, target: string, after: boolean): void {
    if (!item.startsWith(BAR_PREFIX) || !target.startsWith(BAR_PREFIX)) return;
    const entries = this.#entries();
    const order = entries.map((_, i) => i);
    const moved = applyReorder(
      order,
      String,
      item.slice(BAR_PREFIX.length),
      target.slice(BAR_PREFIX.length),
      after,
    );
    this.#model.onChange({
      entries: moved.flatMap((i) => (entries[i] === undefined ? [] : [entries[i]])),
    });
    this.#barSelection.set(moved.indexOf(Number(item.slice(BAR_PREFIX.length))));
  }

  // ── Drawing ────────────────────────────────────────────────────────────

  #renderWell(
    offers: readonly ToolbarOffer[],
    entries: readonly ToolbarEntry[],
    selected: string | null,
  ): void {
    const placed = new Set(entries);
    const groups = new Map<string, ToolbarOffer[]>();
    for (const offer of offers) {
      const list = groups.get(offer.group);
      if (list) list.push(offer);
      else groups.set(offer.group, [offer]);
    }
    const children: Widget[] = [];
    const order: string[] = [];
    for (const [group, list] of groups) {
      const row = new Box().flow("row").wrap().gap(4);
      for (const offer of list) {
        order.push(offer.id);
        const dimmed = !TOOLBAR_SPACERS.has(offer.id) && placed.has(offer.id);
        const chip = this.#chip(offer, true, offer.id === selected)
          .reorderItem(`${WELL_PREFIX}${offer.id}`)
          .onClick(() => {
            this.#wellSelection.set(offer.id);
            this.well.focus(true);
          });
        if (dimmed) chip.opacity(PLACED_OPACITY);
        row.append(chip);
      }
      children.push(new Text(group).style("section"), row);
    }
    this.#wellOrder = order;
    const oldHost = this.well.childNodes.slice();
    this.well.replaceChildren(children);
    for (const node of oldHost) (node as Widget).dispose();
  }

  #renderBar(
    offers: readonly ToolbarOffer[],
    entries: readonly ToolbarEntry[],
    labels: ToolbarLabels,
    selected: number | null,
  ): void {
    const byId = new Map(offers.map((offer) => [offer.id, offer]));
    const chips: Widget[] = [];
    entries.forEach((entry, index) => {
      const offer = byId.get(entry) ?? { id: entry, label: entry, icon: null, group: "" };
      const chip = this.#barChip(offer, labels, index === selected)
        .reorderItem(`${BAR_PREFIX}${String(index)}`)
        .onClick(() => {
          this.#barSelection.set(index);
          this.bar.focus(true);
        });
      chips.push(chip);
    });
    const old = this.bar.childNodes.slice();
    this.bar.replaceChildren(chips);
    for (const node of old) (node as Widget).dispose();
  }

  /** A chip for the well: glyph and label. */
  #chip(offer: ToolbarOffer, withText: boolean, selected: boolean): Box {
    const chip = new Box()
      .flow("row")
      .items("center")
      .gap(4)
      .padX(6)
      .padY(3)
      .rounded(3)
      .tooltip(offer.label)
      .cursor("pointer")
      .background(selected ? accentColor(0.2) : buttonColor())
      .border(
        selected ? accentColor(0.7) : foregroundColor(0.25),
        1,
        TOOLBAR_SPACERS.has(offer.id) ? "dashed" : "solid",
      );
    if (offer.icon) chip.append(new Icon(offer.icon));
    if (withText || !offer.icon) chip.append(new Text(offer.label));
    return chip;
  }

  /** A chip for the toolbar copy, shaped as the entry will look on the toolbar. */
  #barChip(offer: ToolbarOffer, labels: ToolbarLabels, selected: boolean): Box {
    const edge = selected ? accentColor(0.7) : foregroundColor(0.25);
    if (offer.id === "separator")
      return new Box()
        .padX(6)
        .tooltip(offer.label)
        .cursor("pointer")
        .background(selected ? accentColor(0.2) : null)
        .child(new Box().w(1).h(20).background(foregroundColor(0.4)));
    if (offer.id === "space" || offer.id === "flexible-space")
      return new Box()
        .w(offer.id === "space" ? 16 : 56)
        .h(24)
        .tooltip(offer.label)
        .cursor("pointer")
        .background(selected ? accentColor(0.2) : null)
        .border(edge, 1, "dashed");
    return this.#chip(offer, labels === "icons-and-text", selected);
  }
}
