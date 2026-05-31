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
// stripFindHighlights() in index.js's save path removes them before
// writeById. Closing the panel also unwraps them.
//
// Two class names survive on the inserted DOM: `.write-find-panel`
// (so the shadow-adopted print stylesheet in index.js can hide it via
// `:host(.printing) .write-find-panel { display:none }`) and
// `.write-find-hit` (the active-match span; styled inside the
// editor-body sheet so the highlight is visible). Everything else —
// row layout, inputs, buttons, count text, match-case toggle — is
// styled inline via `el.style.X = ...` per Phase 2 conventions.

import { editorSelection, savedRangeWithin, restoreRange } from "../../shadow-selection.js";
import { tooltip } from "../../tooltip.js";
import { createIconSpan } from "../../lib/pc-ui-recipes/icon.js";

const PANEL_CLASS = "write-find-panel";
const HIT_CLASS = "write-find-hit";
const ACTIVE_CLASS = "active";

const panels = new WeakMap(); // entry → { panel, ...state }

export function openFind(entry, { focusReplace = false } = {}) {
  let state = panels.get(entry);
  if (!state) state = mountPanel(entry);
  state.panel.hidden = false;
  // Seed the search from the current selection when it's plain text. The
  // editor lives in the window's shadow root, so resolve the selection
  // shadow-aware (document.getSelection() reports the host on Safari/Firefox).
  const selText = savedRangeWithin(entry.root, entry.editor)
    ? editorSelection(entry.root).toString().trim()
    : "";
  if (selText && selText.length <= 120) {
    state.searchInput.value = selText;
    runSearch(entry, state);
  }
  (focusReplace ? state.replaceInput : state.searchInput).focus();
  (focusReplace ? state.replaceInput : state.searchInput).select();
}

export function closeFind(entry) {
  const state = panels.get(entry);
  if (!state) return;
  state.panel.hidden = true;
  clearHighlights(entry.editor);
  state.matches = [];
  state.activeIdx = -1;
}

// Walk all <span class="write-find-hit"> in the editor and unwrap them
// in place (replace with their child nodes, then merge adjacent text
// nodes so the DOM doesn't fragment forever). Called from the save
// path so persisted HTML never carries the temporary highlights.
export function stripFindHighlights(root) {
  const spans = root.querySelectorAll("span." + HIT_CLASS);
  for (const span of spans) {
    const parent = span.parentNode;
    while (span.firstChild) parent.insertBefore(span.firstChild, span);
    parent.removeChild(span);
  }
  root.normalize();
}

// Style helpers — applied to elements as they're built so each
// element's chrome is self-contained (no per-app stylesheet needed).
// Replaces the deleted .write-find-* rules from style.css; values are
// the same modulo the prelude (everything sized 22px / Geist Mono 12).

function styleInput(el) {
  el.style.flex = "1 1 auto";
  el.style.minWidth = "80px";
  el.style.height = "22px";
  el.style.padding = "0 6px";
  el.style.fontFamily = "'Geist Mono', monospace";
  el.style.fontSize = "12px";
}

function styleButton(el) {
  el.style.height = "22px";
  el.style.border = "1px solid rgb(var(--c-accent) / 0.35)";
  el.style.background = "var(--bg-button)";
  el.style.color = "rgb(var(--c-fg) / 0.85)";
  el.style.padding = "0 8px";
  el.style.fontFamily = "'Geist Mono', monospace";
  el.style.fontSize = "12px";
  el.style.cursor = "var(--cursor-pointer)";
  el.addEventListener("mouseenter", () => {
    el.style.background = "rgb(var(--c-accent) / 0.1)";
  });
  el.addEventListener("mouseleave", () => {
    el.style.background = "var(--bg-button)";
  });
}

function el(tag, attrs = {}, text) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    // The find panel mounts inside the window's shadow root, so use the
    // shadow-aware tooltip() instead of a native title= (the global tooltip
    // scraper can't see shadow nodes, and native titles break the OS look).
    else if (k === "title") tooltip(node, v);
    else if (k === "type" || k === "placeholder") node.setAttribute(k, v);
    else node[k] = v;
  }
  if (text != null) node.textContent = text;
  return node;
}

function mountPanel(entry) {
  // Panel container — class is kept so the shadow-adopted print sheet
  // can hide it. Layout chrome is inline.
  const panel = el("div", { class: PANEL_CLASS, hidden: true });
  panel.style.flex = "0 0 auto";
  panel.style.display = "flex";
  panel.style.flexDirection = "column";
  panel.style.gap = "4px";
  panel.style.padding = "4px 6px";
  panel.style.background = "rgb(var(--c-accent) / 0.06)";
  panel.style.borderBottom = "1px solid rgb(var(--c-accent) / 0.3)";

  // Row 1: search + count + nav + close.
  const row1 = document.createElement("div");
  row1.style.display = "flex";
  row1.style.alignItems = "center";
  row1.style.gap = "4px";
  const searchInput = el("input", { type: "search", placeholder: "Find" });
  styleInput(searchInput);
  const countEl = el("span", {}, "0/0");
  // Count chrome — right-aligned narrow column with monospace digits.
  countEl.style.minWidth = "44px";
  countEl.style.textAlign = "right";
  countEl.style.fontFamily = "'Geist Mono', monospace";
  countEl.style.fontSize = "11px";
  countEl.style.color = "rgb(var(--c-fg) / 0.6)";
  const prevBtn = el("button", { type: "button", title: "Previous (Shift+Enter)" });
  styleButton(prevBtn);
  prevBtn.appendChild(createIconSpan("chevron-up"));
  const nextBtn = el("button", { type: "button", title: "Next (Enter)" });
  styleButton(nextBtn);
  nextBtn.appendChild(createIconSpan("chevron-down"));
  const closeBtn = el("button", { type: "button", title: "Close (Esc)" });
  styleButton(closeBtn);
  closeBtn.appendChild(createIconSpan("cancel"));
  row1.append(searchInput, countEl, prevBtn, nextBtn, closeBtn);

  // Row 2: replace + actions + match-case toggle.
  const row2 = document.createElement("div");
  row2.style.display = "flex";
  row2.style.alignItems = "center";
  row2.style.gap = "4px";
  const replaceInput = el("input", { type: "text", placeholder: "Replace" });
  styleInput(replaceInput);
  const replOne = el("button", { type: "button" }, "Replace");
  styleButton(replOne);
  const replAll = el("button", { type: "button" }, "Replace all");
  styleButton(replAll);
  const caseLabel = el("label", {});
  // Match-case toggle text — same monospace dim look as the count.
  caseLabel.style.fontFamily = "'Geist Mono', monospace";
  caseLabel.style.fontSize = "11px";
  caseLabel.style.color = "rgb(var(--c-fg) / 0.7)";
  const caseToggle = el("input", { type: "checkbox" });
  caseLabel.append(caseToggle, document.createTextNode(" Match case"));
  row2.append(replaceInput, replOne, replAll, caseLabel);

  panel.append(row1, row2);
  entry.editor.parentNode.insertBefore(panel, entry.editor);

  const state = {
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
      entry.editor.focus();
    }
  });
  replaceInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closeFind(entry);
      entry.editor.focus();
    }
  });
  prevBtn.addEventListener("click", () => step(entry, state, -1));
  nextBtn.addEventListener("click", () => step(entry, state, 1));
  closeBtn.addEventListener("click", () => {
    closeFind(entry);
    entry.editor.focus();
  });
  replOne.addEventListener("click", () => replaceOne(entry, state));
  replAll.addEventListener("click", () => replaceAll(entry, state));

  return state;
}

function runSearch(entry, state) {
  clearHighlights(entry.editor);
  state.matches = [];
  state.activeIdx = -1;
  const q = state.searchInput.value;
  if (!q) {
    updateCount(state);
    return;
  }
  highlightMatches(entry.editor, q, state.caseToggle.checked, state);
  if (state.matches.length > 0) setActive(state, 0, entry.root);
  updateCount(state);
}

function highlightMatches(root, q, caseSensitive, state) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      if (n.parentElement?.classList?.contains(HIT_CLASS)) return NodeFilter.FILTER_REJECT;
      return n.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });
  const textNodes = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) textNodes.push(n);

  const needle = caseSensitive ? q : q.toLowerCase();
  for (const node of textNodes) {
    const hay = caseSensitive ? node.nodeValue : node.nodeValue.toLowerCase();
    let cursor = 0;
    const pieces = [];
    let idx;
    while ((idx = hay.indexOf(needle, cursor)) !== -1) {
      if (idx > cursor) pieces.push(document.createTextNode(node.nodeValue.slice(cursor, idx)));
      const span = el("span", { class: HIT_CLASS });
      span.textContent = node.nodeValue.slice(idx, idx + q.length);
      pieces.push(span);
      state.matches.push(span);
      cursor = idx + q.length;
      if (q.length === 0) break;
    }
    if (pieces.length === 0) continue;
    if (cursor < node.nodeValue.length)
      pieces.push(document.createTextNode(node.nodeValue.slice(cursor)));
    const frag = document.createDocumentFragment();
    for (const p of pieces) frag.appendChild(p);
    /** @type {Text} */ (node).replaceWith(frag);
  }
}

function clearHighlights(root) {
  stripFindHighlights(root);
}

function setActive(state, idx, root) {
  if (state.activeIdx >= 0 && state.matches[state.activeIdx]) {
    state.matches[state.activeIdx].classList.remove(ACTIVE_CLASS);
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
  restoreRange(root, range);
  updateCount(state);
}

function step(entry, state, dir) {
  if (state.matches.length === 0) return;
  const n = state.matches.length;
  const next = (state.activeIdx + dir + n) % n;
  setActive(state, next, entry.root);
}

function updateCount(state) {
  const total = state.matches.length;
  const idx = total === 0 ? 0 : state.activeIdx + 1;
  state.countEl.textContent = `${idx}/${total}`;
}

function replaceOne(entry, state) {
  const span = state.matches[state.activeIdx];
  if (!span) return;
  span.replaceWith(document.createTextNode(state.replaceInput.value));
  entry.scheduleSaveOnFind?.();
  // Re-run search to refresh indexes — simpler than splice-and-shift,
  // and the replacement could itself contain the needle.
  runSearch(entry, state);
}

function replaceAll(entry, state) {
  if (state.matches.length === 0) return;
  const repl = state.replaceInput.value;
  for (const span of state.matches) {
    span.replaceWith(document.createTextNode(repl));
  }
  state.matches = [];
  state.activeIdx = -1;
  updateCount(state);
  entry.editor.normalize();
  entry.scheduleSaveOnFind?.();
  runSearch(entry, state);
}
