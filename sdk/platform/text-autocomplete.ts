// sdk/platform/text-autocomplete.ts — inline "@mention" autocomplete for an
// opaque `.hostEl()` text-field handout (#627/#807). A body-mounted popover
// anchored under the caret, arrow-key nav, Enter-to-accept, Escape/blur-to-
// dismiss — Chirp's composer/reply fields are the reference caller
// (js/apps/chirp/chirp-window.ts). Takes the host element as `unknown` and
// does the `wrapUnknown` cast HERE, at the platform boundary, so the caller
// never holds a DOM type or calls `wrapUnknown` itself.
//
// The popover is a `document.body` floater (same posture as `sdk/gui/menu.ts`)
// — its CSS is adopted globally once, not into any one shadow root.

import { createEl, wrapUnknown, mountToDocumentBody, type Dispose, type El } from "./dom.ts";

export interface AutocompleteHost {
  /** Candidate screen-names for the current `@fragment` (already filtered). */
  getCandidates(fragment: string): string[];
}

const POPOVER_CSS = `
.chirp-mention-pop {
  position: absolute;
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-fg) / 0.25);
  z-index: 10001;
  min-width: 160px;
  max-width: 260px;
  box-shadow: 2px 2px 6px rgb(0 0 0 / 0.3);
  font-family: 'VT323', monospace;
  font-size: 14px;
}
.chirp-mention-pop-item {
  padding: 4px 8px;
  cursor: var(--cursor-pointer);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: rgb(var(--c-fg) / 1);
}
.chirp-mention-pop-item:hover,
.chirp-mention-pop-item.is-selected {
  background: rgb(var(--c-accent) / 0.18);
  color: rgb(var(--c-accent) / 1);
}
`;
let popoverSheetInstalled = false;
function ensurePopoverCss(): void {
  if (popoverSheetInstalled) return;
  popoverSheetInstalled = true;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(POPOVER_CSS);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

/** Attach @mention autocomplete to an opaque `.hostEl()` textarea/input
 *  handout. Returns a disposer that removes the listeners and the shared
 *  popover. */
export function attachAutocomplete(hostEl: unknown, host: AutocompleteHost): Dispose {
  const el = wrapUnknown(hostEl);
  ensurePopoverCss();
  let popoverEl: El | null = null;
  let items: string[] = [];
  let index = -1;

  function destroy(): void {
    if (popoverEl) {
      popoverEl.remove();
      popoverEl = null;
    }
    items = [];
    index = -1;
  }

  function highlight(i: number): void {
    if (!popoverEl) return;
    const rows = popoverEl.queryAll(".chirp-mention-pop-item");
    for (let k = 0; k < rows.length; k++) rows[k].toggleClass("is-selected", k === i);
  }

  function accept(name: string): void {
    const before = el.getValue().slice(0, el.selectionStart());
    const after = el.getValue().slice(el.selectionStart());
    const replaced = before.replace(/@([A-Za-z0-9_]*)$/, "@" + name + " ");
    el.setValue(replaced + after);
    const pos = replaced.length;
    el.setSelectionRange(pos, pos);
    el.notifyInput();
    destroy();
    el.focus();
  }

  function render(candidates: string[]): void {
    if (!candidates.length) {
      destroy();
      return;
    }
    if (!popoverEl) {
      popoverEl = createEl("div");
      popoverEl.addClass("chirp-mention-pop");
      mountToDocumentBody(popoverEl);
    }
    popoverEl.clearChildren();
    items = candidates;
    index = -1;
    for (const name of candidates) {
      const row = createEl("div");
      row.addClass("chirp-mention-pop-item");
      row.text("@" + name);
      row.on("mousedown", (e) => {
        e.preventDefault(); // keep the textarea focused
        accept(name);
      });
      popoverEl.append(row);
    }
    const rect = el.measure();
    popoverEl.style("left", rect.left + "px");
    popoverEl.style("top", rect.bottom + 4 + "px");
  }

  function onInput(): void {
    const before = el.getValue().slice(0, el.selectionStart());
    const m = /@([A-Za-z0-9_]*)$/.exec(before);
    if (m) render(host.getCandidates(m[1]));
    else destroy();
  }

  const offInput = el.on("input", onInput);

  const offKeys = el.onKeys((k) => {
    if (k.kind !== "down") return;
    if (!popoverEl) return;
    if (k.key === "ArrowDown") {
      k.preventDefault();
      index = Math.min(index + 1, items.length - 1);
      highlight(index);
    } else if (k.key === "ArrowUp") {
      k.preventDefault();
      index = Math.max(index - 1, 0);
      highlight(index);
    } else if (k.key === "Enter" && index >= 0) {
      k.preventDefault();
      accept(items[index]);
    } else if (k.key === "Escape") {
      destroy();
    }
  });

  const offBlur = el.on("blur", () => {
    // Delay so a mousedown on a popover row lands first.
    setTimeout(() => destroy(), 150);
  });

  return () => {
    offInput();
    offKeys();
    offBlur();
    destroy();
  };
}
