// sdk/gui/inline-completion.ts — a generic "trigger-character + fragment"
// inline completion popover owned by an exact Input or TextArea.
// App-neutral: the trigger character, the candidate source, and the row
// renderer are all caller-supplied opts — nothing here names any one app's
// grammar or CSS classes. Built on the retained `openListbox`
// (sdk/gui/internal/widgets/listbox.ts), the SAME anchored/update-in-place/
// caller-owned-highlight primitive run-dialog's suggestion popup and Buzz's
// `@mention` autocomplete use. The renderer owns its document-level portal.
//
// First consumer: Chirp's composer/reply fields
// (apps/chirp/chirp-window.ts), replacing an earlier
// sdk/platform/text-autocomplete.ts (landed during #627/#807) that hard-coded
// Chirp's `.chirp-mention-pop*` class names and the `@`-grammar directly into
// the platform layer — a shared/generic layer must never know about a
// specific app (CLAUDE.md). This module is the generalized replacement: it
// lives in sdk/gui (an app-neutral widget layer, same posture as
// `openListbox`/`openMenu`), not sdk/platform (the DOM-capability boundary).
//
// Text-control mechanics stay behind Input/TextArea's typed value, selection,
// key, focus, and geometry APIs; callers never hold a DOM value.

import { Box } from "./internal/widgets/box.ts";
import type { Input } from "./internal/widgets/input.ts";
import type { TextArea } from "./internal/widgets/text-area.ts";
import type { Widget } from "./internal/widgets/widget.ts";
import { openListbox, type Listbox } from "./internal/widgets/listbox.ts";
import type { Dispose } from "../std/signal.ts";
import { widgetKernel } from "./internal/widget-kernel-access.ts";

export interface InlineCompletionOpts<T> {
  /** The single character that starts a completion fragment (e.g. "@"). */
  trigger: string;
  /** Resolve candidates for the current fragment (already filtered/sorted).
   *  Called on every keystroke inside a fragment. */
  getCandidates(fragment: string): T[];
  /** Render one candidate row. Default: a plain text row showing
   *  `trigger + label(item)`. */
  renderRow?: (item: T, index: number) => Widget;
  /** Row label when no custom `renderRow` is given. Default: `String(item)`. */
  label?: (item: T) => string;
  /** Text inserted after `trigger` when a candidate is accepted (a trailing
   *  space always follows). Default: `label(item)`. */
  insertText?: (item: T) => string;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Attach trigger-character inline completion to an exact textarea/input
 *  widget. Returns a disposer that removes the listeners and
 *  closes any open popover. */
export function attachInlineCompletion<T>(
  widget: Input | TextArea,
  opts: InlineCompletionOpts<T>,
): Dispose {
  const triggerRe = new RegExp(escapeRegExp(opts.trigger) + "([A-Za-z0-9_]*)$");
  const label = opts.label ?? ((item: T) => String(item));
  const insertText = opts.insertText ?? label;
  const renderRow =
    opts.renderRow ??
    ((item: T) =>
      new Box()
        .padX(8)
        .padY(4)
        .text(opts.trigger + label(item)));

  let listbox: Listbox | null = null;
  let items: T[] = [];
  let highlightIndex = -1;
  let attached = true;
  let cancelBlur: Dispose | null = null;

  function cancelPendingBlur(): void {
    cancelBlur?.();
    cancelBlur = null;
  }

  function reset(): void {
    listbox = null;
    items = [];
    highlightIndex = -1;
  }

  function destroy(): void {
    cancelPendingBlur();
    listbox?.close();
    reset();
  }

  function accept(item: T): void {
    const selection = widget.getSelection()?.from ?? 0;
    const value = widget.getValue();
    const before = value.slice(0, selection);
    const after = value.slice(selection);
    const replaced = before.replace(triggerRe, opts.trigger + insertText(item) + " ");
    const pos = replaced.length;
    widget.editValue(replaced + after, pos);
    destroy();
    widget.focus();
  }

  function render(candidates: T[]): void {
    if (!candidates.length) {
      destroy();
      return;
    }
    items = candidates;
    highlightIndex = -1;
    if (!listbox) {
      const handle = openListbox(
        { anchor: widget, placement: "bottom-start" },
        widgetKernel(widget).requireEnvironment(),
      )
        .onActivate(({ index }) => {
          const item = items[index];
          if (item !== undefined) accept(item);
        })
        .onDismiss(() => {
          if (listbox === handle) reset();
        });
      listbox = handle;
    }
    listbox.rows(candidates.map(renderRow));
    listbox.highlight(-1);
  }

  function onInput(): void {
    const selection = widget.getSelection()?.from ?? 0;
    const before = widget.getValue().slice(0, selection);
    const m = triggerRe.exec(before);
    if (m?.[1] !== undefined) render(opts.getCandidates(m[1]));
    else destroy();
  }

  widget.onInput(() => {
    if (attached) onInput();
  });

  widget.onKeyDown((key) => {
    if (!attached) return;
    if (!listbox) return;
    if (key.key === "ArrowDown") {
      key.preventDefault();
      highlightIndex = Math.min(highlightIndex + 1, items.length - 1);
      listbox.highlight(highlightIndex);
    } else if (key.key === "ArrowUp") {
      key.preventDefault();
      highlightIndex = Math.max(highlightIndex - 1, 0);
      listbox.highlight(highlightIndex);
    } else if (key.key === "Enter" && highlightIndex >= 0) {
      key.preventDefault();
      {
        const item = items[highlightIndex];
        if (item !== undefined) accept(item);
      }
    } else if (key.key === "Escape") {
      destroy();
    }
  });

  widget.onBlur(() => {
    // Delay so a pointerdown on a popover row (openListbox's own
    // pointerdown+preventDefault accept handler) lands first.
    if (!attached) return;
    cancelPendingBlur();
    cancelBlur = widgetKernel(widget)
      .requireEnvironment()
      .services.scheduler.delay(150, () => {
        cancelBlur = null;
        if (attached) destroy();
      });
  });

  widget.onFocus(cancelPendingBlur);
  const dispose = () => {
    if (!attached) return;
    attached = false;
    destroy();
  };
  widget.own(dispose);
  return dispose;
}
