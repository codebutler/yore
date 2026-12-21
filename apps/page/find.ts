// Find/Replace — the panel that sits above the editor in a Page window. One
// panel per window; opening it a second time re-focuses the search field.
//
// Matching used to be a `createTreeWalker` over the editor's text nodes, which
// meant a match could never straddle an inline element (searching "abc" across
// `<b>ab</b>c` found nothing). It is now plain string matching over
// `RichTextSurface.getText()` — the platform's flat text space (#627 Phase 5
// stage 2, Decision 2) — with the hits handed back as `{from,to}` offset
// ranges. The surface owns the paint (`setHighlights`), so this file holds no
// span, no Range and no DOM at all; the panel is toolkit widgets.
//
// Highlights are presentation-only and must not survive a save — the surface
// strips them out of `getHtml()`, which is what the save, the collab payload
// and every undo snapshot read.

import {
  Box,
  Button,
  Checkbox,
  Icon,
  Input,
  SearchField,
  accentColor as accent,
  buttonColor as bgButton,
  foregroundColor as fg,
  inputColor as bgInput,
  type RichTextRange,
  Style,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { signal, type Signal } from "../../sdk/std/signal.ts";
import { notify } from "../../sdk/system/notify.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import type { PageEntry } from "./driver.ts";

interface FindState {
  panel: Box;
  replacing: boolean;
  replaceButtons: readonly Button[];
  hidden: Signal<boolean>;
  search: SearchField;
  replace: Input;
  count: Text;
  caseSensitive: Signal<boolean>;
  matches: RichTextRange[];
  activeIdx: number;
}

const panels = new WeakMap<PageEntry, FindState>();

export function openFind(entry: PageEntry, opts: { focusReplace?: boolean } = {}): void {
  const { focusReplace = false } = opts;
  let state = panels.get(entry);
  if (!state) state = mountPanel(entry);
  state.hidden.set(false);
  // Seed the search from the current selection when it's plain text.
  const selText = (entry.surface?.selectedText() ?? "").trim();
  if (selText && selText.length <= 120) {
    state.search.value(selText);
    runSearch(entry, state);
  }
  if (focusReplace) state.replace.selectAll();
  else state.search.focus();
}

export function closeFind(entry: PageEntry): void {
  const state = panels.get(entry);
  if (!state) return;
  state.hidden.set(true);
  entry.surface?.clearHighlights();
  state.matches = [];
  state.activeIdx = -1;
}

// ── panel chrome ─────────────────────────────────────────────────────────
// Fluent equivalents of the classic `.write-find-*` rules the driver's content
// sheet used to carry. Port what PAINTED: the inputs' remaining look (bg,
// border, letter-spacing) still comes from the adopted base sheet, so only the
// declarations the app sheet actually contributed are restated here.

const fieldStyle = (i: Input, mobile: boolean) =>
  i
    .grow()
    .minW(80)
    .h(mobile ? 36 : 22)
    .padX(mobile ? 8 : 6)
    .padY(0)
    .codeFont()
    .size(mobile ? 14 : 12);

const panelButton = (mobile: boolean, label?: string) =>
  (label === undefined ? new Button() : new Button().text(label))
    .minW(mobile && label === undefined ? 36 : 0)
    .h(mobile ? 36 : 22)
    .padX(mobile ? 10 : 8)
    .padY(0)
    .codeFont()
    .size(mobile ? 13 : 12)
    .border(accent(0.35))
    .background(bgButton())
    .foreground(fg(0.85))
    .cursor("pointer")
    .hover(new Style().background(accent(0.1)));

function mountPanel(entry: PageEntry): FindState {
  const mobile = isMobile();
  const hidden = signal(true);
  const caseSensitive = signal(false);

  // The toolkit's search box, so its × clear button is the same widget on
  // every renderer (a bare `type="search"` field showed Chromium's own ×
  // and nothing natively). Framed like the Replace field below it.
  const search = new SearchField({ placeholder: "Find" })
    .grow()
    .minW(80)
    .h(mobile ? 36 : 22)
    .padX(mobile ? 8 : 6)
    .padY(0)
    .gap(4)
    .codeFont()
    .size(mobile ? 14 : 12)
    .border(accent(0.4))
    .background(bgInput());
  const replace = fieldStyle(new Input({ bare: true }).type("text").placeholder("Replace"), mobile);
  const count = new Text()
    .text("0/0")
    .minW(44)
    .align("right")
    .codeFont()
    .size(mobile ? 12 : 11)
    .foreground(fg(0.6));

  const prevBtn = panelButton(mobile)
    .tooltip("Previous (Shift+Enter)")
    .child(new Icon("chevron-up"));
  const nextBtn = panelButton(mobile).tooltip("Next (Enter)").child(new Icon("chevron-down"));
  const closeBtn = panelButton(mobile).tooltip("Close (Esc)").child(new Icon("cancel"));
  const replOne = panelButton(mobile, "Replace");
  const replAll = panelButton(mobile, "Replace all");
  const caseToggle = new Checkbox("Match case")
    .codeFont()
    .size(mobile ? 12 : 11)
    .foreground(fg(0.7));

  const row = () => new Box().flexRow().flexWrap("wrap").items("center").gap(4);
  const row1 = row().children([search, count, prevBtn, nextBtn, closeBtn]);
  const row2 = row().children([replace, replOne, replAll, caseToggle]);

  const panel = new Box()
    .searchRegion()
    .ariaLabel("Find and replace")
    .flexCol()
    .gap(4)
    .padX(6)
    .padY(4)
    .background(accent(0.06))
    .borderBottom(accent(0.3))
    .bindHidden(hidden)
    .children([row1, row2]);

  const state: FindState = {
    panel,
    hidden,
    search,
    replace,
    count,
    caseSensitive,
    matches: [],
    activeIdx: -1,
    replacing: false,
    replaceButtons: [replOne, replAll],
  };
  panels.set(entry, state);

  search.onInput(() => {
    runSearch(entry, state);
  });
  caseToggle.onChange((on) => {
    caseSensitive.set(on);
    runSearch(entry, state);
  });
  search.onKeys((k) => {
    if (k.kind !== "down") return;
    if (k.key === "Enter") {
      step(entry, state, k.modifiers.shift ? -1 : 1);
      k.consume();
      return;
    } else if (k.key === "Escape") {
      closeFind(entry);
      entry.surface?.focus();
      k.consume();
      return;
    }
  });
  replace.onEscape(() => {
    closeFind(entry);
    entry.surface?.focus();
  });
  prevBtn.onClick(() => {
    step(entry, state, -1);
  });
  nextBtn.onClick(() => {
    step(entry, state, 1);
  });
  closeBtn.onClick(() => {
    closeFind(entry);
    entry.surface?.focus();
  });
  replOne.onClick(() => {
    void replaceMatches(entry, state, false);
  });
  replAll.onClick(() => {
    void replaceMatches(entry, state, true);
  });

  entry.view.mountFind(panel);
  return state;
}

// ── search ───────────────────────────────────────────────────────────────

function runSearch(entry: PageEntry, state: FindState): void {
  const surface = entry.surface;
  if (!surface) return;
  surface.clearHighlights();
  state.matches = [];
  state.activeIdx = -1;
  const q = state.search.getValue();
  if (!q) {
    updateCount(state);
    return;
  }
  const text = surface.getText();
  const caseSensitive = state.caseSensitive.get();
  const hay = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? q : q.toLowerCase();
  let cursor = 0;
  for (;;) {
    const idx = hay.indexOf(needle, cursor);
    if (idx === -1) break;
    state.matches.push({ from: idx, to: idx + q.length });
    cursor = idx + q.length;
  }
  surface.setHighlights(state.matches, 0);
  if (state.matches.length > 0) {
    state.activeIdx = 0;
    surface.revealHighlight(0);
  }
  updateCount(state);
}

function step(entry: PageEntry, state: FindState, dir: 1 | -1): void {
  if (state.matches.length === 0) return;
  const n = state.matches.length;
  state.activeIdx = (state.activeIdx + dir + n) % n;
  entry.surface?.revealHighlight(state.activeIdx);
  updateCount(state);
}

function updateCount(state: FindState): void {
  const total = state.matches.length;
  const idx = total === 0 ? 0 : state.activeIdx + 1;
  state.count.text(`${String(idx)}/${String(total)}`);
}

async function replaceMatches(entry: PageEntry, state: FindState, all: boolean): Promise<void> {
  const surface = entry.surface;
  const ranges = all
    ? state.matches
    : [state.matches[state.activeIdx]].filter((value): value is RichTextRange => !!value);
  if (!surface || !ranges.length || state.replacing || entry.win.isClosed()) return;
  state.replacing = true;
  for (const button of state.replaceButtons) button.enabled(false);
  const active = () =>
    !entry.win.isClosed() && entry.surface === surface && panels.get(entry) === state;
  try {
    surface.clearHighlights();
    await surface.replaceRanges(ranges, state.replace.getValue());
    if (!active()) return;
    entry.scheduleSaveOnFind?.(all ? "Replace All" : "Replace");
    runSearch(entry, state);
  } catch (error) {
    console.error("[page] replacement failed:", error);
    if (active()) {
      notify("Could not replace the selected matches.", { title: "Page", timeout: 5000 });
      runSearch(entry, state);
    }
  } finally {
    state.replacing = false;
    if (active()) for (const button of state.replaceButtons) button.enabled(true);
  }
}
