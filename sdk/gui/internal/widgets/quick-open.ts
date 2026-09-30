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
import { fuzzyFilter } from "../../../std/fuzzy.ts";
import { computed, signal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { Icon } from "./icon.ts";
import { Input } from "./input.ts";
import { openPopover, type PopoverHandle } from "./popover.ts";
import { SelectList, type SelectListItem } from "./select-list.ts";
import { foregroundColor, windowColor } from "./widget.ts";

export interface QuickOpenItem<T> {
  readonly id: T;
  /** What the query matches, and the row's text. */
  readonly label: string;
  /** Dim text after it (a symbol's class and file). */
  readonly detail?: string;
  /** A glyph before it (the symbol's kind). */
  readonly icon?: string;
  /** The key that runs it too, at the row's end (a command's "F5"). */
  readonly shortcut?: string;
}

/** A second list the same palette searches when the query starts with
 *  `prefix` — `>` for commands, as in every code editor. The prefix stays in
 *  the field; what follows it is the query. */
export interface QuickOpenMode<T> {
  readonly prefix: string;
  readonly items: readonly QuickOpenItem<T>[];
  /** What the list says when nothing matches in this mode. */
  readonly empty?: string;
}

export interface QuickOpenOptions<T> {
  /** The box the palette hangs centred from the top of. */
  readonly anchor: Bounds;
  readonly items: readonly QuickOpenItem<T>[];
  /** The field's hint ("Go to symbol in project"). */
  readonly placeholder: string;
  /** Picked (Enter, or a click): the palette has closed. */
  onPick(id: T): void;
  /** Closed without a pick, or after one. */
  onClose?(): void;
  /** What the list says when nothing matches. */
  readonly empty?: string;
  readonly width?: number;
  /** Lists reached by a typed prefix (`>` for a command palette). */
  readonly modes?: readonly QuickOpenMode<T>[];
  /** The field's text on open, the caret after it (">" opens in a mode;
   *  the text a trigger field had begun). */
  readonly query?: string;
}

/** The mode a query is in: the first whose prefix it starts with. */
export function quickOpenMode<T>(
  query: string,
  modes: readonly QuickOpenMode<T>[] | undefined,
): QuickOpenMode<T> | null {
  return modes?.find((m) => m.prefix && query.startsWith(m.prefix)) ?? null;
}

/** What the palette lists for `query`: its mode's items (the prefix and the
 *  space after it dropped from the query) or the default ones, best match
 *  first, with the marked characters. */
export function quickOpenMatches<T>(
  query: string,
  items: readonly QuickOpenItem<T>[],
  modes?: readonly QuickOpenMode<T>[],
) {
  const active = quickOpenMode(query, modes);
  const text = active ? query.slice(active.prefix.length).trimStart() : query;
  return fuzzyFilter(text, active ? active.items : items, (item) => item.label);
}

/** Rows shown at most: a query narrows the rest. */
const MAX_ROWS = 200;

export function openQuickOpen<T>(
  options: QuickOpenOptions<T>,
  environment: UiEnvironment,
): PopoverHandle {
  const room = options.anchor.right - options.anchor.left - 24;
  const width = Math.min(options.width ?? 520, Math.max(240, room));
  const initial = options.query ?? "";
  const query = signal(initial);
  const mode = computed(() => quickOpenMode(query.get(), options.modes));
  const matches = computed(() =>
    quickOpenMatches(query.get(), options.items, options.modes).slice(0, MAX_ROWS),
  );
  const empty = computed(() => mode.get()?.empty ?? options.empty ?? "No matches");
  const rows = computed((): readonly SelectListItem<number>[] =>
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
  let handle: PopoverHandle | null = null;

  const pick = (index: number | null) => {
    const hit = index === null ? undefined : matches.get()[index];
    if (!hit) return;
    handle?.close();
    options.onPick(hit.item.id);
  };
  const list = new SelectList<number>()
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
  handle = openPopover(
    {
      anchor: {
        left: center - width / 2,
        right: center + width / 2,
        top: options.anchor.top + 4,
        bottom: options.anchor.top + 4,
      },
      content,
      placement: "bottom-start",
      band: "menu",
      onDismiss: () => {
        offKeys();
        options.onClose?.();
      },
    },
    environment,
  );
  input.focus().setTextSelection({ start: initial.length, end: initial.length });
  return handle;
}
