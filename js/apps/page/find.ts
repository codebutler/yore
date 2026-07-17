// Find/Replace — overlay panel that mounts inside the Write window
// above the editor. Each Write window has at most one panel; opening
// the panel a second time re-focuses the search input.
//
// Matching strategy: walk the editor's text nodes on every query
// change, build a list of (textNode, start, end) ranges, then wrap
// each match in a <span class="write-find-hit">. The active match
// gets .active. Navigation Next/Prev cycles the active index and
// scrolls into view.
//
// The spans are presentation-only and must not survive a save —
// stripFindHighlights() unwraps them before a save serializes the body
// (see page-window.ts's serializeBody, which strips them inline).
// Closing the panel also unwraps them.
//
// DOM-typed driver: checked with the real `dom` lib by tsconfig.drivers.json
// (whose `files` list also exempts it from the no-DOM gate), zero `any`.
// `entry` is the shared PageEntry from page-window.ts.

import { editorSelection, savedRangeWithin, restoreRange } from "../../shadow-selection.ts";
import { tooltip } from "../../tooltip.js";
import type { PageEntry } from "./page-window.ts";

const PANEL_CLASS = "write-find-panel";
const HIT_CLASS = "write-find-hit";
const ACTIVE_CLASS = "active";

interface FindState {
  panel: HTMLDivElement;
  searchInput: HTMLInputElement;
  replaceInput: HTMLInputElement;
  countEl: HTMLSpanElement;
  caseToggle: HTMLInputElement;
  matches: HTMLSpanElement[];
  activeIdx: number;
}

const panels = new WeakMap<PageEntry, FindState>();

export function openFind(entry: PageEntry, opts: { focusReplace?: boolean } = {}): void {
  const { focusReplace = false } = opts;
  let state = panels.get(entry);
  if (!state) state = mountPanel(entry);
  state.panel.hidden = false;
  // Seed the search from the current selection when it's plain text. The
  // editor lives in the window's shadow root, so resolve the selection
  // shadow-aware (document.getSelection() reports the host on Safari/Firefox).
  const editor = entry.editor!;
  const selRoot = entry.root as Document | ShadowRoot;
  const selText = savedRangeWithin(selRoot, editor)
    ? (editorSelection(selRoot)?.toString().trim() ?? "")
    : "";
  if (selText && selText.length <= 120) {
    state.searchInput.value = selText;
    runSearch(entry, state);
  }
  const target = focusReplace ? state.replaceInput : state.searchInput;
  target.focus();
  target.select();
}

export function closeFind(entry: PageEntry): void {
  const state = panels.get(entry);
  if (!state) return;
  state.panel.hidden = true;
  clearHighlights(entry.editor!);
  state.matches = [];
  state.activeIdx = -1;
}

// Walk all <span class="write-find-hit"> in `root` and unwrap them in place
// (replace with their child nodes, then merge adjacent text nodes so the DOM
// doesn't fragment forever).
export function stripFindHighlights(root: HTMLElement): void {
  const spans = root.querySelectorAll("span." + HIT_CLASS);
  for (const span of spans) {
    const parent = span.parentNode!;
    while (span.firstChild) parent.insertBefore(span.firstChild, span);
    parent.removeChild(span);
  }
  root.normalize();
}

type ElAttrs = Record<string, string | boolean | undefined>;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: ElAttrs = {},
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined) continue;
    if (k === "class") node.className = String(v);
    // The find panel mounts inside the window's shadow root, so use the
    // shadow-aware tooltip() instead of a native title= (the global tooltip
    // scraper can't see shadow nodes, and native titles break the OS look).
    else if (k === "title") tooltip(node, String(v));
    else if (k === "type" || k === "placeholder") node.setAttribute(k, String(v));
    else if (k === "hidden") (node as HTMLElement).hidden = Boolean(v);
    else (node as unknown as Record<string, unknown>)[k] = v;
  }
  if (text != null) node.textContent = text;
  return node;
}

function mountPanel(entry: PageEntry): FindState {
  const panel = el("div", { class: PANEL_CLASS, hidden: true });

  // Row 1: search + count + nav + close.
  const row1 = el("div", { class: "write-find-row" });
  const searchInput = el("input", {
    class: "write-find-search",
    type: "search",
    placeholder: "Find",
  });
  const countEl = el("span", { class: "write-find-count" }, "0/0");
  const prevBtn = el("button", {
    class: "write-find-prev",
    type: "button",
    title: "Previous (Shift+Enter)",
  });
  prevBtn.appendChild(el("span", { class: "px-icon px-chevron-up" }));
  const nextBtn = el("button", { class: "write-find-next", type: "button", title: "Next (Enter)" });
  nextBtn.appendChild(el("span", { class: "px-icon px-chevron-down" }));
  const closeBtn = el("button", {
    class: "write-find-close",
    type: "button",
    title: "Close (Esc)",
  });
  closeBtn.appendChild(el("span", { class: "px-icon px-cancel" }));
  row1.append(searchInput, countEl, prevBtn, nextBtn, closeBtn);

  // Row 2: replace + actions + match-case toggle.
  const row2 = el("div", { class: "write-find-row" });
  const replaceInput = el("input", {
    class: "write-find-replace",
    type: "text",
    placeholder: "Replace",
  });
  const replOne = el("button", { class: "write-find-replace-one", type: "button" }, "Replace");
  const replAll = el("button", { class: "write-find-replace-all", type: "button" }, "Replace all");
  const caseLabel = el("label", { class: "write-find-toggle" });
  const caseToggle = el("input", { class: "write-find-case", type: "checkbox" });
  caseLabel.append(caseToggle, document.createTextNode(" Match case"));
  row2.append(replaceInput, replOne, replAll, caseLabel);

  panel.append(row1, row2);
  const editor = entry.editor!;
  editor.parentNode!.insertBefore(panel, editor);

  const state: FindState = {
    panel,
    searchInput,
    replaceInput,
    countEl,
    caseToggle,
    matches: [],
    activeIdx: -1,
  };
  panels.set(entry, state);

  searchInput.addEventListener("input", () => runSearch(entry, state));
  caseToggle.addEventListener("change", () => runSearch(entry, state));
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      step(entry, state, e.shiftKey ? -1 : 1);
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeFind(entry);
      editor.focus();
    }
  });
  replaceInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closeFind(entry);
      editor.focus();
    }
  });
  prevBtn.addEventListener("click", () => step(entry, state, -1));
  nextBtn.addEventListener("click", () => step(entry, state, 1));
  closeBtn.addEventListener("click", () => {
    closeFind(entry);
    editor.focus();
  });
  replOne.addEventListener("click", () => replaceOne(entry, state));
  replAll.addEventListener("click", () => replaceAll(entry, state));

  return state;
}

function runSearch(entry: PageEntry, state: FindState): void {
  const editor = entry.editor!;
  clearHighlights(editor);
  state.matches = [];
  state.activeIdx = -1;
  const q = state.searchInput.value;
  if (!q) {
    updateCount(state);
    return;
  }
  highlightMatches(editor, q, state.caseToggle.checked, state);
  if (state.matches.length > 0) setActive(state, 0, entry.root);
  updateCount(state);
}

function highlightMatches(
  root: HTMLElement,
  q: string,
  caseSensitive: boolean,
  state: FindState,
): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      if (n.parentElement?.classList?.contains(HIT_CLASS) ?? false) return NodeFilter.FILTER_REJECT;
      return n.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });
  const textNodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) textNodes.push(n as Text);

  const needle = caseSensitive ? q : q.toLowerCase();
  for (const node of textNodes) {
    const value = node.nodeValue!;
    const hay = caseSensitive ? value : value.toLowerCase();
    let cursor = 0;
    const pieces: Node[] = [];
    let idx: number;
    while ((idx = hay.indexOf(needle, cursor)) !== -1) {
      if (idx > cursor) pieces.push(document.createTextNode(value.slice(cursor, idx)));
      const span = el("span", { class: HIT_CLASS });
      span.textContent = value.slice(idx, idx + q.length);
      pieces.push(span);
      state.matches.push(span);
      cursor = idx + q.length;
      if (q.length === 0) break;
    }
    if (pieces.length === 0) continue;
    if (cursor < value.length) pieces.push(document.createTextNode(value.slice(cursor)));
    const frag = document.createDocumentFragment();
    for (const p of pieces) frag.appendChild(p);
    node.replaceWith(frag);
  }
}

function clearHighlights(root: HTMLElement): void {
  stripFindHighlights(root);
}

function setActive(state: FindState, idx: number, root: PageEntry["root"]): void {
  if (state.activeIdx >= 0 && state.matches[state.activeIdx]) {
    state.matches[state.activeIdx]!.classList.remove(ACTIVE_CLASS);
  }
  state.activeIdx = idx;
  const span = state.matches[idx];
  if (!span) return;
  span.classList.add(ACTIVE_CLASS);
  span.scrollIntoView({ block: "nearest", behavior: "smooth" });
  // Place the editor selection on the active match so Replace acts on it.
  // The span lives in the editor's shadow root, so the Range is built from
  // shadow nodes and re-selected through the shadow-aware helper.
  const range = document.createRange();
  range.selectNodeContents(span);
  restoreRange(root as Document | ShadowRoot, range);
  updateCount(state);
}

function step(entry: PageEntry, state: FindState, dir: 1 | -1): void {
  if (state.matches.length === 0) return;
  const n = state.matches.length;
  const next = (state.activeIdx + dir + n) % n;
  setActive(state, next, entry.root);
}

function updateCount(state: FindState): void {
  const total = state.matches.length;
  const idx = total === 0 ? 0 : state.activeIdx + 1;
  state.countEl.textContent = `${idx}/${total}`;
}

function replaceOne(entry: PageEntry, state: FindState): void {
  const span = state.matches[state.activeIdx];
  if (!span) return;
  span.replaceWith(document.createTextNode(state.replaceInput.value));
  entry.scheduleSaveOnFind?.();
  // Re-run search to refresh indexes — simpler than splice-and-shift,
  // and the replacement could itself contain the needle.
  runSearch(entry, state);
}

function replaceAll(entry: PageEntry, state: FindState): void {
  if (state.matches.length === 0) return;
  const repl = state.replaceInput.value;
  for (const span of state.matches) {
    span.replaceWith(document.createTextNode(repl));
  }
  state.matches = [];
  state.activeIdx = -1;
  updateCount(state);
  entry.editor!.normalize();
  entry.scheduleSaveOnFind?.();
  runSearch(entry, state);
}
