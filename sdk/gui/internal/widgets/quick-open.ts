// The quick-open palette (#950 retained widgets): a query field over a list
// that narrows as it is typed — fuzzy, best match first, the matched
// characters marked (../fuzzy.ts). Up/Down move the choice, Enter picks it,
// Escape or a click elsewhere closes. Go to Symbol in Project / in File
// (every Wren editor) is the first caller; the items and what a pick does
// are the caller's, the palette only chooses.
//
// Modes: a query that starts with a mode's prefix searches that mode's list
// instead — `>` for commands, as in every code editor. The prefix stays in the field; deleting it returns to
// the default list. `query` opens the palette with text already typed.
//
// It hangs from the top of the anchor it is given (the caller's window or
// editor), centred on it, as a floating popover in the menu band, so it
// paints over a dialog around the editor too. Its keys go on the desktop's
// key stack above whatever opened it (a dialog's Enter-is-OK stays out).

import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import type { Bounds } from "../floating-layer.ts";
import { fuzzyMatch } from "../../../std/fuzzy.ts";
import { computed, signal } from "../../../std/signal.ts";
import { shortcutContent } from "../shortcut-glyphs.ts";
import { Style } from "../style.ts";
import { Box } from "./box.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { Icon } from "./icon.ts";
import { Input } from "./input.ts";
import { Popover, type PopoverOptions } from "./popover.ts";
import { type ListViewItem, ListView } from "./list-view.ts";
import type { ListViewRow } from "./list-view-row.ts";
import { Text } from "./text.ts";
import {
  accentColor,
  foregroundColor,
  transparentColor,
  windowColor,
  type Widget,
} from "./widget.ts";
import { itemAt } from "../../../std/array.ts";

/** One row of a quick-open palette. */
export interface QuickOpenItem {
  /** The row's id: `onPick` reports it. */
  readonly id: string;
  /** What the query matches, and the row's text. */
  readonly label: string;
  /** Dim text after it (a symbol's class and file). */
  readonly detail?: string;
  /** More text the query matches, never shown or marked (a preset's folder
   *  path). A match here ranks below a like match in the label. */
  readonly keywords?: string;
  /** A glyph before it (the symbol's kind). */
  readonly icon?: string;
  /** The key that runs it too, at the row's end (a command's "F5"). */
  readonly shortcut?: string;
  /** A checkmark at the row's end: a toggle that is on. */
  readonly checked?: boolean;
  /** How `checked` shows: a check mark ("check", the default) or a radio
   *  dot ("radio", the chosen one of a set). */
  readonly indicator?: "check" | "radio";
  /** Dims the row: it is listed but cannot be picked. */
  readonly disabled?: boolean;
  /** A chevron at the row's end: picking it opens a list. */
  readonly opens?: boolean;
}

/** A second list the same palette searches when the query starts with
 *  `prefix` — `>` for commands, as in every code editor. The prefix stays in
 *  the field; what follows it is the query. */
export interface QuickOpenMode {
  /** What a query starts with to search this list (">"). */
  readonly prefix: string;
  /** The list's rows. */
  readonly items: readonly QuickOpenItem[];
  /** What the list says when nothing matches in this mode. */
  readonly empty?: string;
}

/** What a quick-open palette lists and where it hangs. */
export interface QuickOpenOptions {
  /** The box the palette hangs centred from the top of. */
  readonly anchor: Bounds;
  /** The rows a plain query searches. */
  readonly items: readonly QuickOpenItem[];
  /** The field's hint ("Go to symbol in project"). */
  readonly placeholder: string;
  /** What the list says when nothing matches. */
  readonly empty?: string;
  /** The palette's width, in pixels (520 by default). */
  readonly width?: number;
  /** Lists reached by a typed prefix (`>` for a command palette). */
  readonly modes?: readonly QuickOpenMode[];
  /** The field's text on open, the caret after it (">" opens in a mode;
   *  the text a trigger field had begun). */
  readonly query?: string;
}

/** The mode a query is in: the first whose prefix it starts with. */
export function quickOpenMode(
  query: string,
  modes: readonly QuickOpenMode[] | undefined,
): QuickOpenMode | null {
  return modes?.find((m) => m.prefix && query.startsWith(m.prefix)) ?? null;
}

/** What the palette lists for `query`: its mode's items (the prefix and the
 *  space after it dropped from the query) or the default ones, best match
 *  first, with the marked characters. */
export function quickOpenMatches(
  query: string,
  items: readonly QuickOpenItem[],
  modes?: readonly QuickOpenMode[],
) {
  const active = quickOpenMode(query, modes);
  const text = active ? query.slice(active.prefix.length).trimStart() : query;
  const scored: { item: QuickOpenItem; marks: readonly number[]; score: number; index: number }[] =
    [];
  (active ? active.items : items).forEach((item, index) => {
    const label = fuzzyMatch(text, item.label);
    const extra = item.keywords ? fuzzyMatch(text, item.keywords) : null;
    const extraScore = extra ? extra.score - KEYWORD_PENALTY : -Infinity;
    if (label && label.score >= extraScore)
      scored.push({ item, marks: label.marks, score: label.score, index });
    else if (extra) scored.push({ item, marks: [], score: extraScore, index });
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map(({ item, marks }) => ({ item, marks }));
}

/** How far a match in an item's keywords ranks below the same match in its
 *  label: a name that says it beats a folder that does. */
const KEYWORD_PENALTY = 20;

/** Rows shown at most: a query narrows the rest. */
export const QUICK_OPEN_MAX_ROWS = 200;

/** The label's runs: marked characters bold in the accent. */
function markedLabel(label: string, marks: readonly number[]): Text {
  const text = new Text().style("inline").ellipsis().minW(0).grow();
  if (!marks.length) return text.text(label);
  const set = new Set(marks);
  const runs: { text: string; marked: boolean }[] = [];
  for (let i = 0; i < label.length; i++) {
    const marked = set.has(i);
    const last = runs.at(-1);
    if (last && last.marked === marked) last.text += label.charAt(i);
    else runs.push({ text: label.charAt(i), marked });
  }
  return text.replaceChildren(
    runs.map((run) =>
      run.marked
        ? new Text(run.text).style("inline").weight("bold").foreground(accentColor())
        : new Text(run.text).style("inline"),
    ),
  );
}

/** The width of a row's glyph, and of the slot kept for it. */
const ROW_GLYPH = 14;

/** A small glyph at a row's edge. */
const rowGlyph = (name: string) => new Icon(name).w(ROW_GLYPH).h(ROW_GLYPH).flexNone();

/** How a quick-open row is laid out. */
export interface QuickOpenRowOptions {
  /** Keep the glyph's slot in a row that has none, so every label in the
   *  list starts at one edge (the Command Palette's lists mix both). */
  readonly glyphSlot?: boolean;
}

/** Where a row's label starts, from the row's edge, when its glyph slot is
 *  kept: a section header over such rows lines up with their labels. */
export const QUICK_OPEN_LABEL_INSET = 10 + ROW_GLYPH + 6;

/**
 * Fills a list row with a quick-open item: its glyph, its label (the
 * matched characters marked), the dim detail, the key, and at the end a
 * checkmark (a toggle that is on) or a chevron (it opens a list). A
 * disabled item is dimmed. The Command Palette's rows are these too.
 */
export function fillQuickOpenRow(
  row: ListViewRow,
  item: QuickOpenItem,
  marks: readonly number[] = [],
  options: QuickOpenRowOptions = {},
): void {
  row
    .gap(6)
    .padY(3)
    .foreground(foregroundColor(0.85))
    .selectedStyle(new Style().background(accentColor(0.28)).foreground(foregroundColor()));
  if (item.icon) row.leading(rowGlyph(item.icon));
  else if (options.glyphSlot) row.leading(new Box().w(ROW_GLYPH).h(ROW_GLYPH).flexNone());
  row.child(markedLabel(item.label, marks));
  // The detail and the key are in the row's own face and size, dimmed: the
  // pixel face is only sharp at its own size.
  if (item.detail)
    row.child(
      new Text(item.detail).style("inline").foreground(foregroundColor(0.5)).flexNone().nowrap(),
    );
  // A fixed line height keeps a row with a key as tall as one without (the
  // key-cap glyphs are inline 1em boxes).
  if (item.shortcut)
    row.child(
      new Text()
        .style("inline")
        .text(shortcutContent(item.shortcut))
        .lineHeight(1)
        .foreground(foregroundColor(0.55))
        .flexNone()
        .nowrap()
        .mL(8),
    );
  if (item.checked)
    row.trailing(rowGlyph(item.indicator === "radio" ? "radio-on" : "check").ariaLabel("On"));
  else if (item.opens) row.trailing(rowGlyph("chevron-right"));
  if (item.disabled) row.opacity(0.45).cursor("default");
  // Dimmed is not only a look: assistive technology hears it too.
  widgetKernel(row).semantics({ disabled: item.disabled === true });
}

/** A row's key: its place, and what its item shows that the list's own
 *  comparison does not see (its glyph, checkmark, chevron). */
export function quickOpenRowKey(index: number, item: QuickOpenItem): string {
  return [
    index,
    item.id,
    item.icon ?? "",
    item.checked ? (item.indicator ?? "check") : 0,
    item.opens ? 1 : 0,
  ].join("\u0001");
}

/** The list row for an item: what the list compares to keep a row. */
export function quickOpenListItem(
  index: number,
  item: QuickOpenItem,
  marks: readonly number[],
): ListViewItem<string> {
  return {
    id: quickOpenRowKey(index, item),
    label: item.label,
    marks,
    ...(item.detail ? { detail: item.detail } : {}),
    ...(item.shortcut ? { shortcut: item.shortcut } : {}),
    ...(item.disabled ? { muted: true } : {}),
  };
}

/** The palette's query field: borderless, its frame's full width. */
export function quickOpenInput(placeholder: string): Input {
  // The base input face draws a border and a focus ring through a bare
  // field too; this field is the frame's, which draws the only edge.
  return new Input({ bare: true })
    .placeholder(placeholder)
    .ariaLabel(placeholder)
    .autocomplete("off")
    .spellcheck(false)
    .wFull()
    .padX(10)
    .padY(8)
    .boxBorder()
    .background(transparentColor())
    .noBorder()
    .foreground(foregroundColor())
    .focusStyle(new Style().focusRing());
}

/** The palette's frame: a field over its list, a rule between them, edge to
 *  edge in a bordered window-coloured box. It clips, so a list sliding in
 *  (a pushed submenu) stays inside it. */
export function quickOpenFrame(width: number, label: string, input: Input, list: Widget): Box {
  return new Box()
    .flexCol()
    .w(width)
    .clip()
    .background(windowColor())
    .border(foregroundColor(0.35))
    .shadow(foregroundColor(0.3), 0, 4, 14)
    .ariaLabel(label)
    .children([input, new Box().h(1).flexNone().background(foregroundColor(0.15)), list]);
}

/** The least height of a palette's list: room for its empty note ("No
 *  matching commands"), which is laid over the list and would have none in
 *  an empty list of no height. */
const QUICK_OPEN_LIST_MIN_HEIGHT = 32;

/** A palette's result list fills its rows with matched commands or items. */
class QuickOpenList extends ListView<string> {
  constructor(fill: (index: number, row: ListViewRow) => void) {
    super();
    this.setRowTemplate(({ index, row }) => {
      fill(index, row);
    });
    this.noBorder().size(16).maxH(320).scrollY().thinScrollbar().minH(QUICK_OPEN_LIST_MIN_HEIGHT);
  }
}

/** Makes the result list shared by Quick Open and the command palette. */
export function quickOpenList(fill: (index: number, row: ListViewRow) => void): ListView<string> {
  return new QuickOpenList(fill);
}

/** The width a palette takes over a box: `width`, narrowed to fit. */
export function quickOpenWidth(anchor: Bounds, width = 520): number {
  return Math.min(width, Math.max(240, anchor.right - anchor.left - 24));
}

/** A row of a quick-open palette was picked. */
export interface QuickOpenPick {
  /** The row's id. */
  readonly id: string;
}

let firePick: (palette: QuickOpen, id: string) => void;
let makeQuickOpen: (options: PopoverOptions) => QuickOpen;

/**
 * A quick-open palette: a query field over a list that narrows as it is
 * typed (fuzzy, best first), hung from the top of a box. Picking a row closes
 * it and reports `onPick`; Escape or a press outside closes it too
 * (`onDismiss`, after a pick as well). Open one with `openQuickOpen`.
 */
export class QuickOpen extends Popover {
  #pick: ((sample: QuickOpenPick) => void) | null = null;

  static {
    firePick = (palette, id) => palette.#pick?.({ id });
    makeQuickOpen = (options) => new QuickOpen(options);
  }

  private constructor(options: PopoverOptions) {
    super(options);
  }

  /** A row was picked (Enter, or a click): its id. The palette has closed. */
  onPick(handler: (sample: QuickOpenPick) => void): this {
    this.#pick = handler;
    return this;
  }
}

/**
 * Opens a quick-open palette on the desktop's floating layer.
 *
 * @example
 * ```ts
 * import { Text, openQuickOpen } from "../../sdk/gui/toolkit.ts";
 * import { environmentOf } from "../../sdk/gui/environment.ts";
 * const anchor = new Text("Here");
 * openQuickOpen(
 *   {
 *     anchor: anchor.measure(),
 *     placeholder: "Go to…",
 *     items: [{ id: "a", label: "Apples" }, { id: "b", label: "Bananas" }],
 *   },
 *   environmentOf(anchor),
 * ).onPick(({ id }) => console.log(id));
 * ```
 */
export function openQuickOpen(options: QuickOpenOptions, environment: UiEnvironment): QuickOpen {
  const width = quickOpenWidth(options.anchor, options.width);
  const initial = options.query ?? "";
  const query = signal(initial);
  const mode = computed(() => quickOpenMode(query.get(), options.modes));
  const matches = computed(() =>
    quickOpenMatches(query.get(), options.items, options.modes).slice(0, QUICK_OPEN_MAX_ROWS),
  );
  const empty = computed(() => mode.get()?.empty ?? options.empty ?? "No matches");
  const rows = computed((): readonly ListViewItem<string>[] =>
    matches.get().map(({ item, marks }, index) => quickOpenListItem(index, item, marks)),
  );
  const chosen = signal<number | null>(matches.get().length ? 0 : null);
  let handle: QuickOpen | null = null;

  const pick = (index: number | null) => {
    const hit = index === null ? undefined : matches.get()[index];
    if (!hit || !handle || hit.item.disabled) return;
    const palette = handle;
    palette.close();
    firePick(palette, hit.item.id);
  };
  const list = quickOpenList((index, row) => {
    const hit = itemAt(matches.get(), index);
    if (hit) fillQuickOpenRow(row, hit.item, hit.marks);
  });
  list
    .bindRows(rows)
    .bindValue(computed(() => rows.get()[chosen.get() ?? -1]?.id ?? null))
    .onChange((key) => {
      pick(list.indexOfKey(key));
    })
    .bindEmpty(empty);
  const input = quickOpenInput(options.placeholder)
    .value(initial)
    .onInput((value) => {
      query.set(value);
      chosen.set(matches.get().length ? 0 : null);
    });
  const move = (by: number) => {
    const count = matches.get().length;
    if (!count) return;
    const now = chosen.get() ?? -1;
    const next = Math.max(0, Math.min(count - 1, now + by));
    chosen.set(next);
    list.revealIndex(next);
  };
  const offKeys = environment.services.keyboard.push("quick-open", (e) => {
    if (e.kind !== "down") return;
    switch (e.key) {
      case "ArrowDown":
        move(1);
        return true;
      case "ArrowUp":
        move(-1);
        return true;
      case "PageDown":
        move(10);
        return true;
      case "PageUp":
        move(-10);
        return true;
      case "Enter":
        pick(chosen.get());
        return true;
      default:
        return false;
    }
  });

  const content = quickOpenFrame(width, options.placeholder, input, list);
  const center = (options.anchor.left + options.anchor.right) / 2;
  handle = makeQuickOpen({
    anchor: {
      left: center - width / 2,
      right: center + width / 2,
      top: options.anchor.top + 4,
      bottom: options.anchor.top + 4,
    },
    content,
    placement: "bottom-start",
    band: "menu",
  }).openOverlay(environment);
  handle.onDismiss(offKeys);
  input.focus().setTextSelection({ start: initial.length, end: initial.length });
  return handle;
}
