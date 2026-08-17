// sdk/gui/inline-completion.ts — a generic "trigger-character + fragment"
// inline completion popover for an opaque `.hostEl()` text-field handout.
// App-neutral: the trigger character, the candidate source, and the row
// renderer are all caller-supplied opts — nothing here names any one app's
// grammar or CSS classes. Built on `openListbox` (sdk/gui/listbox.ts, itself
// built on `Surface` — sdk/gui/surface.ts), the SAME anchored/update-in-place/
// caller-owned-highlight primitive run-dialog's suggestion popup and Buzz's
// `@mention` autocomplete (js/apps/buzz/buzz-window.ts) already use — not a
// hand-rolled `document.body` floater with its own globally-adopted sheet.
//
// First consumer: Chirp's composer/reply fields
// (js/apps/chirp/chirp-window.ts), replacing an earlier
// sdk/platform/text-autocomplete.ts (landed during #627/#807) that hard-coded
// Chirp's `.chirp-mention-pop*` class names and the `@`-grammar directly into
// the platform layer — a shared/generic layer must never know about a
// specific app (CLAUDE.md). This module is the generalized replacement: it
// lives in sdk/gui (an app-neutral widget layer, same posture as
// `openListbox`/`openMenu`), not sdk/platform (the DOM-capability boundary).
//
// The host element arrives as a `Host` handle and is unwrapped via
// `Host.node()` (sdk/platform/dom.ts) — same posture as every other
// `.hostEl()` consumer — so a DOM-free caller never holds a DOM type itself.

import { Box, type Widget } from "./toolkit.ts";
import { openListbox, type ListboxHandle } from "./listbox.ts";
import type { Host, Dispose } from "../platform/dom.ts";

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

/** Attach trigger-character inline completion to an opaque `.hostEl()`
 *  textarea/input handout. Returns a disposer that removes the listeners and
 *  closes any open popover. */
export function attachInlineCompletion<T>(hostEl: Host, opts: InlineCompletionOpts<T>): Dispose {
  const el = hostEl.node();
  if (!(el instanceof HTMLInputElement) && !(el instanceof HTMLTextAreaElement)) {
    throw new Error("Inline completion requires an input or textarea");
  }
  const field: HTMLInputElement | HTMLTextAreaElement = el;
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

  let listbox: ListboxHandle<T> | null = null;
  let items: T[] = [];
  let highlightIndex = -1;

  function reset(): void {
    listbox = null;
    items = [];
    highlightIndex = -1;
  }

  function destroy(): void {
    listbox?.close();
    reset();
  }

  function accept(item: T): void {
    const selection = field.selectionStart ?? 0;
    const before = field.value.slice(0, selection);
    const after = field.value.slice(selection);
    const replaced = before.replace(triggerRe, opts.trigger + insertText(item) + " ");
    field.value = replaced + after;
    const pos = replaced.length;
    field.setSelectionRange(pos, pos);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    destroy();
    field.focus();
  }

  function render(candidates: T[]): void {
    if (!candidates.length) {
      destroy();
      return;
    }
    items = candidates;
    highlightIndex = -1;
    if (!listbox) {
      const handle = openListbox<T>({
        anchor: () => field.getBoundingClientRect(),
        placement: "bottom-start",
        renderRow,
        onActivate: (item) => accept(item),
        onDismiss: () => {
          if (listbox === handle) reset();
        },
      });
      listbox = handle;
    }
    listbox.setItems(candidates);
    listbox.setHighlight(-1);
  }

  function onInput(): void {
    const before = field.value.slice(0, field.selectionStart ?? 0);
    const m = triggerRe.exec(before);
    if (m) render(opts.getCandidates(m[1]));
    else destroy();
  }

  field.addEventListener("input", onInput);
  const offInput = () => field.removeEventListener("input", onInput);

  const onKeyDown = (event: Event) => {
    if (!(event instanceof KeyboardEvent)) return;
    const k = event;
    if (!listbox) return;
    if (k.key === "ArrowDown") {
      k.preventDefault();
      highlightIndex = Math.min(highlightIndex + 1, items.length - 1);
      listbox.setHighlight(highlightIndex);
    } else if (k.key === "ArrowUp") {
      k.preventDefault();
      highlightIndex = Math.max(highlightIndex - 1, 0);
      listbox.setHighlight(highlightIndex);
    } else if (k.key === "Enter" && highlightIndex >= 0) {
      k.preventDefault();
      accept(items[highlightIndex]);
    } else if (k.key === "Escape") {
      destroy();
    }
  };
  field.addEventListener("keydown", onKeyDown);
  const offKeys = () => field.removeEventListener("keydown", onKeyDown);

  const onBlur = () => {
    // Delay so a pointerdown on a popover row (openListbox's own
    // pointerdown+preventDefault accept handler) lands first.
    setTimeout(() => destroy(), 150);
  };
  field.addEventListener("blur", onBlur);
  const offBlur = () => field.removeEventListener("blur", onBlur);

  return () => {
    offInput();
    offKeys();
    offBlur();
    destroy();
  };
}
