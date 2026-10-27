// The quick-open palette (#950 retained widgets): a query field over a list
// that narrows as it is typed — fuzzy, best match first, the matched
// characters marked (../fuzzy.ts). Up/Down move the choice, Enter picks it,
// Escape or a click elsewhere closes. Go to Symbol in Project / in File
// (every Wren editor) is the first caller; the items and what a pick does
// are the caller's, the palette only chooses.
//
// Modes: a query that starts with a mode's prefix searches that mode's list
// instead — `>` for commands (sdk/system/command-palette.ts gathers a window's), as in
// every code editor. The prefix stays in the field; deleting it returns to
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
import { Box } from "./box.ts";
import { Icon } from "./icon.ts";
import { Input } from "./input.ts";
import { Popover, type PopoverOptions } from "./popover.ts";
import { type ListViewItem, ListView } from "./list-view.ts";
import { foregroundColor, windowColor } from "./widget.ts";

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
const MAX_ROWS = 200;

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
  const room = options.anchor.right - options.anchor.left - 24;
  const width = Math.min(options.width ?? 520, Math.max(240, room));
  const initial = options.query ?? "";
  const query = signal(initial);
  const mode = computed(() => quickOpenMode(query.get(), options.modes));
  const matches = computed(() =>
    quickOpenMatches(query.get(), options.items, options.modes).slice(0, MAX_ROWS),
  );
  const empty = computed(() => mode.get()?.empty ?? options.empty ?? "No matches");
  const rows = computed((): readonly ListViewItem<number>[] =>
    matches.get().map(({ item, marks }, index) => ({
      id: index,
      label: item.label,
      marks,
      ...(item.detail ? { detail: item.detail } : {}),
      ...(item.shortcut ? { shortcut: item.shortcut } : {}),
      ...(item.icon ? { leading: new Icon(item.icon).w(14).h(14).flexNone() } : {}),
    })),
  );
  const chosen = signal<number | null>(matches.get().length ? 0 : null);
  let handle: QuickOpen | null = null;

  const pick = (index: number | null) => {
    const hit = index === null ? undefined : matches.get()[index];
    if (!hit || !handle) return;
    const palette = handle;
    palette.close();
    firePick(palette, hit.item.id);
  };
  const list = new ListView<number>()
    .bindRows(rows)
    .bindValue(chosen)
    .onChange((index) => pick(index))
    .bindEmpty(empty)
    .maxH(320)
    .scrollY()
    .minH(0);
  const input = new Input()
    .placeholder(options.placeholder)
    .ariaLabel(options.placeholder)
    .autocomplete("off")
    .spellcheck(false)
    .wFull()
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
    list.childNodes[next]?.scrollIntoView();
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

  const content = new Box()
    .flexCol()
    .gap(4)
    .p(6)
    .w(width)
    .background(windowColor())
    .border(foregroundColor(0.35))
    .shadow(foregroundColor(0.3), 0, 4, 14)
    .ariaLabel(options.placeholder)
    .children([input, list]);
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
