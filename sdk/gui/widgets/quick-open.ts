// The quick-open palette (#950 retained widgets): a query field over a list
// that narrows as it is typed — fuzzy, best match first, the matched
// characters marked (../fuzzy.ts). Up/Down move the choice, Enter picks it,
// Escape or a click elsewhere closes. Go to Symbol in Project / in File
// (every Wren editor) is the first caller; the items and what a pick does
// are the caller's, the palette only chooses.
//
// It hangs from the top of the anchor it is given (the caller's window or
// editor), centred on it, as a floating popover in the menu band, so it
// paints over a dialog around the editor too. Its keys go on the desktop's
// key stack above whatever opened it (a dialog's Enter-is-OK stays out).

import type { UiEnvironment } from "../../platform/ui-environment.ts";
import type { Bounds } from "../floating-layer.ts";
import { fuzzyFilter } from "../fuzzy.ts";
import { computed, signal } from "../reactive.ts";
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
}

/** Rows shown at most: a query narrows the rest. */
const MAX_ROWS = 200;

export function openQuickOpen<T>(
  options: QuickOpenOptions<T>,
  environment: UiEnvironment,
): PopoverHandle {
  const room = options.anchor.right - options.anchor.left - 24;
  const width = Math.min(options.width ?? 520, Math.max(240, room));
  const query = signal("");
  const matches = computed(() =>
    fuzzyFilter(query.get(), options.items, (item) => item.label).slice(0, MAX_ROWS),
  );
  const rows = computed((): readonly SelectListItem<number>[] =>
    matches.get().map(({ item, marks }, index) => ({
      id: index,
      label: item.label,
      marks,
      ...(item.detail ? { detail: item.detail } : {}),
      ...(item.icon ? { leading: new Icon(item.icon).w(14).h(14).flexNone() } : {}),
    })),
  );
  const chosen = signal<number | null>(0);
  let handle: PopoverHandle | null = null;

  const pick = (index: number | null) => {
    const hit = index === null ? undefined : matches.get()[index];
    if (!hit) return;
    handle?.close();
    options.onPick(hit.item.id);
  };
  const list = new SelectList<number>(rows, chosen, {
    onChange: (index) => pick(index),
    empty: options.empty ?? "No matches",
  })
    .maxH(320)
    .scrollY()
    .minH(0);
  const input = new Input()
    .placeholder(options.placeholder)
    .ariaLabel(options.placeholder)
    .autocomplete("off")
    .spellcheck(false)
    .wFull()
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
    .bg(windowColor())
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
  input.focus();
  return handle;
}
