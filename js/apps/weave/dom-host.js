// weave/dom-host.js — DOM-side wiring for the Weave toolkit view. The view
// hands elements over as opaque hostEl handles; this module (plain .js —
// outside the no-DOM gate) owns the CodeMirror mount, the two splitters,
// the preview iframe's srcdoc/nav, cb-tree's dnd flag + null-value setter,
// and the New Page dialog's custom body.

import { createCodeEditor } from "../../code-editor.js";
import { wireSplitter } from "../../splitter.js";
import { wireIframeNav } from "../../net-web/iframe-nav.js";
import { customDialog } from "../../dialog.js";

// Editor/preview split as the editor's fraction of the row width, so it
// adapts to window resizes (mirrors the Text app).
const SPLIT_KEY = "cb.weave.previewSplit";
const SPLIT_MIN = 0.2;
const SPLIT_MAX = 0.8;
function clampSplit(r) {
  return Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, r));
}
export function storedSplit() {
  try {
    const r = parseFloat(localStorage.getItem(SPLIT_KEY) || "");
    return Number.isFinite(r) ? clampSplit(r) : 0.5;
  } catch {
    return 0.5;
  }
}

/** Mount CodeMirror into the editor host. @param {any} parentEl */
export function mountEditor(parentEl, onChange) {
  return createCodeEditor({
    parent: /** @type {HTMLElement} */ (parentEl),
    language: "markdown",
    onChange,
  });
}

// Editor fraction of the row, applied as a percentage so it tracks window
// resizes; the preview pane (flex: 1 1 0) takes the remainder.
/** @param {any} areaWrapEl */
export function applySplit(areaWrapEl, ratio) {
  /** @type {HTMLElement} */ (areaWrapEl).style.flex = `0 0 ${(ratio * 100).toFixed(2)}%`;
}
/** @param {any} areaWrapEl */
export function clearSplit(areaWrapEl) {
  /** @type {HTMLElement} */ (areaWrapEl).style.flex = "";
}

/** The editor↔preview divider (ratio persisted).
 *  @param {any} splitterEl @param {any} areaWrapEl @param {any} editEl */
export function wireEditorSplitter(splitterEl, areaWrapEl, editEl) {
  const areaWrap = /** @type {HTMLElement} */ (areaWrapEl);
  const edit = /** @type {HTMLElement} */ (editEl);
  wireSplitter(/** @type {HTMLElement} */ (splitterEl), {
    axis: "x",
    getSize: () => areaWrap.getBoundingClientRect().width,
    setSize: (px) => {
      const total = edit.getBoundingClientRect().width;
      if (total <= 0) return;
      const ratio = clampSplit(px / total);
      applySplit(areaWrap, ratio);
      try {
        localStorage.setItem(SPLIT_KEY, ratio.toFixed(4));
      } catch {}
    },
  });
}

/** Resizable pages tree (persisted px width).
 *  @param {any} splitterEl @param {any} treeEl */
export function wirePagesSplitter(splitterEl, treeEl) {
  const tree = /** @type {HTMLElement} */ (treeEl);
  wireSplitter(/** @type {HTMLElement} */ (splitterEl), {
    axis: "x",
    getSize: () => tree.getBoundingClientRect().width,
    setSize: (px) => {
      tree.style.flex = `0 0 ${px}px`;
      tree.style.width = px + "px";
    },
    min: 120,
    max: 360,
    persistKey: "weave.tree.w",
  });
}

/** Set the preview iframe's srcdoc. @param {any} frameEl */
export function setFrameContent(frameEl, html) {
  /** @type {HTMLIFrameElement} */ (frameEl).srcdoc = html;
}

/** Intercept the preview iframe's form submits (srcdoc has no real URL).
 *  @param {any} frameEl @param {Parameters<typeof wireIframeNav>[1]} handlers */
export function wireFrame(frameEl, handlers) {
  wireIframeNav(/** @type {HTMLIFrameElement} */ (frameEl), handlers);
}

/** Enable cb-tree drag-drop moves. @param {any} treeEl */
export function enableTreeDnd(treeEl) {
  /** @type {{ dnd: boolean }} */ (treeEl).dnd = true;
}

/** cb-tree's value setter, allowing null (clear selection) — the toolkit
 *  Tree wrapper types it string-only. @param {any} treeEl */
export function setTreeValue(treeEl, value) {
  /** @type {{ value: string | null }} */ (treeEl).value = value;
}

/**
 * "New Page" dialog: title + format (Markdown or HTML). The format picks the
 * file extension and starter; a custom body (input + cb-select) the toolkit
 * dialogs don't model. Resolves { title, ext } or null on cancel.
 * @returns {Promise<{ title: string, ext: ".md" | ".html" } | null>}
 */
export async function promptNewPage() {
  const body = document.createElement("div");
  body.className = "cb-prompt-body";
  const label = document.createElement("div");
  label.className = "cb-prompt-label";
  label.textContent = "Page title";
  const input = document.createElement("input");
  input.type = "text";
  input.className = "cb-input-flat";
  input.style.width = "100%";
  input.style.boxSizing = "border-box";
  const fmtRow = document.createElement("label");
  fmtRow.style.cssText = "display:flex;align-items:center;gap:8px;margin-top:10px;";
  const fmtLabel = document.createElement("span");
  fmtLabel.textContent = "Format";
  const select = document.createElement("cb-select");
  for (const [value, text] of [
    ["md", "Markdown"],
    ["html", "HTML"],
  ]) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = text;
    select.appendChild(opt);
  }
  fmtRow.append(fmtLabel, select);
  body.append(label, input, fmtRow);
  setTimeout(() => input.focus(), 0);

  const ok = await customDialog({ title: "New Page", body, okLabel: "Create" });
  if (!ok) return null;
  const ext = /** @type {any} */ (select).value === "html" ? ".html" : ".md";
  return { title: input.value.trim(), ext };
}
